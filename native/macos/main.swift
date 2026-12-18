import AppKit

func alert(_ message: String, _ detail: String, action: String) -> NSAlert {
    NSApplication.shared.setActivationPolicy(.accessory)
    NSApp.activate()
    let dialog = NSAlert()
    dialog.messageText = message
    dialog.informativeText = detail
    dialog.addButton(withTitle: "취소")
    dialog.addButton(withTitle: action)
    return dialog
}

func prompt(username: String?) throws -> Input {
    let dialog = alert("Mail MCP 계정 확인",
        "비즈메카 EZ 메일 주소와 POP3/IMAP 전용 비밀번호를 입력하세요. 받은편지함 연결을 확인한 뒤 저장 여부를 묻습니다.",
        action: "연결 확인")
    let address = NSTextField(string: username ?? "")
    address.placeholderString = "메일 주소"
    address.setAccessibilityLabel("메일 주소")
    address.isEditable = username == nil
    let password = NSSecureTextField()
    password.placeholderString = "POP3/IMAP 전용 비밀번호"
    password.setAccessibilityLabel("POP3/IMAP 전용 비밀번호")
    let stack = NSStackView(views: [address, password])
    stack.orientation = .vertical
    stack.alignment = .leading
    stack.frame = NSRect(x: 0, y: 0, width: 340, height: 60)
    for field in [address, password] { field.widthAnchor.constraint(equalToConstant: 340).isActive = true }
    dialog.accessoryView = stack
    dialog.window.initialFirstResponder = username == nil ? address : password
    defer { password.stringValue = "" }
    guard dialog.runModal() == .alertSecondButtonReturn else { throw Failure.cancelled }
    return Input(username: username ?? address.stringValue, password: password.stringValue)
}

func confirm(command: Command, profile: Profile) -> Bool {
    let dialog: NSAlert
    if command == .confirmExisting {
        let scope = profile.startBoundary.date ?? "전체 이력"
        dialog = alert("기존 메일 계정을 연결할까요?",
            "\(profile.username)\n조회 범위는 \(scope)입니다. 선택한 앱에 이 계정의 메일 읽기를 허용합니다.",
            action: "연결")
    } else if command == .remove {
        dialog = alert("Mail MCP 전용 로그인 정보를 삭제할까요?",
            "\(profile.username)\n이 Mac의 키체인에서 전용 비밀번호와 조회 범위를 삭제합니다. 서버 메일과 다른 앱의 비밀번호는 유지됩니다.",
            action: "삭제")
        dialog.alertStyle = .warning
    } else {
        let boundary = profile.startBoundary
        let scope = boundary.date.map { "\($0) 00:00 (\(boundary.timeZone))부터" } ?? "전체 이력"
        dialog = alert("Mail MCP 설정을 저장할까요?",
            "\(profile.username)\n조회 범위는 \(scope)입니다. 비밀번호는 이 Mac의 키체인에 저장됩니다. 조회한 메일은 연결한 AI 서비스에 전달될 수 있습니다. 회사 정책과 조회 범위를 확인하세요.",
            action: "저장")
    }
    return dialog.runModal() == .alertSecondButtonReturn
}

let root = "/Library/MailMCP/\(releaseVersion)/MailMCP.app"
var vault = Vault(team: publisherTeam)
do {
    try launch(Array(CommandLine.arguments.dropFirst()), environment: ProcessInfo.processInfo.environment, verify: {
        try verifyInstallation(root: root, team: publisherTeam)
    }, load: { try vault.load() }, prompt: prompt, confirm: confirm, run: {
        try runNode(resources: root + "/Contents/Resources", arguments: $0, envelope: $1)
    }, save: { try vault.save($0) })
} catch {
    let failure = error as? Failure ?? .runtime
    FileHandle.standardError.write(Data((failure.rawValue + "\n").utf8))
    exit(1)
}
