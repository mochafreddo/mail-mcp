import Foundation
import Security
import CryptoKit
import Darwin

// Build script substitutes these public constants; no secret is compiled in.
let installedRoot = "__INSTALL_ROOT__"
let stageRoot = "__STAGE_ROOT__"
let manifestDigest = "__MANIFEST_DIGEST__"

enum BridgeFailure: String, Error {
    case input = "MCP_INPUT_REJECTED", installation = "INSTALLATION_NOT_APPROVED"
    case integrity = "INTEGRITY_REJECTED", locked = "KEYCHAIN_LOCKED"
    case unavailable = "KEYCHAIN_UNAVAILABLE", interaction = "KEYCHAIN_USER_INTERACTION_REQUIRED"
    case authFailed = "KEYCHAIN_AUTH_FAILED"
    case missing = "KEYCHAIN_ITEM_NOT_FOUND", account = "ACCOUNT_NOT_READY"
    case runtime = "MCP_RUNTIME_UNAVAILABLE"
    case reserved = "AUTH_ATTEMPT_ALREADY_RESERVED"
    case exists = "ITEM_EXISTS_NO_OVERWRITE", cancelled = "USER_CANCELLED"
}
func keychainFailure(_ code:OSStatus) -> BridgeFailure {
    switch code {
    case errSecInteractionNotAllowed,errSecInteractionRequired:return .interaction
    case errSecAuthFailed:return .authFailed
    case errSecItemNotFound:return .missing
    default:return .unavailable
    }
}
struct Manifest: Decodable { let files: [String:String] }
func digest(_ url: URL) throws -> String {
    let handle = try FileHandle(forReadingFrom:url); defer { try? handle.close() }
    var hash = SHA256()
    while let chunk = try handle.read(upToCount:1024*1024), !chunk.isEmpty { hash.update(data:chunk) }
    return hash.finalize().map { String(format:"%02x",$0) }.joined()
}
func verify(_ root: String) throws {
    let fm=FileManager.default, base=URL(fileURLWithPath:root)
    guard base.resolvingSymlinksInPath().path == root else { throw BridgeFailure.integrity }
    let manifestURL=base.appendingPathComponent("manifest.json")
    guard try digest(manifestURL)==manifestDigest else { throw BridgeFailure.integrity }
    let manifest=try JSONDecoder().decode(Manifest.self,from:Data(contentsOf:manifestURL))
    guard !manifest.files.isEmpty, manifest.files.count<10000 else { throw BridgeFailure.integrity }
    var observed=Set<String>()
    let payload=base.appendingPathComponent("payload")
    guard try payload.resourceValues(forKeys:[.isSymbolicLinkKey]).isSymbolicLink != true else { throw BridgeFailure.integrity }
    guard let entries=fm.enumerator(at:payload,includingPropertiesForKeys:[.isSymbolicLinkKey,.isRegularFileKey,.isDirectoryKey]) else { throw BridgeFailure.integrity }
    for case let url as URL in entries {
        let values=try url.resourceValues(forKeys:[.isSymbolicLinkKey,.isRegularFileKey,.isDirectoryKey])
        guard values.isSymbolicLink != true else { throw BridgeFailure.integrity }
        if values.isDirectory == true { continue }
        guard values.isRegularFile == true, url.path.hasPrefix(root+"/payload/") else { throw BridgeFailure.integrity }
        let relative=String(url.path.dropFirst(root.count+1))
        guard let expected=manifest.files[relative], try digest(url)==expected else { throw BridgeFailure.integrity }
        observed.insert(relative)
    }
    guard observed==Set(manifest.files.keys) else { throw BridgeFailure.integrity }
}
func readPassword(_ account: String, allowInteraction:Bool=false) throws -> String {
    let service: String
    if account=="primary" { service="__KEYCHAIN_SERVICE__" }
    else { throw BridgeFailure.account }
    let uiStatus=SecKeychainSetUserInteractionAllowed(allowInteraction)
    defer {if allowInteraction {_ = SecKeychainSetUserInteractionAllowed(false)}}
    guard uiStatus==errSecSuccess else {throw KeychainStatusFailure(stage:"DISABLE_UI",status:uiStatus)}
    var keychain: SecKeychain?
    let openStatus=SecKeychainOpen("__LOGIN_KEYCHAIN__",&keychain)
    guard openStatus==errSecSuccess,let keychain else {throw KeychainStatusFailure(stage:"OPEN_LOGIN",status:openStatus)}
    var status: SecKeychainStatus=0
    let lockStatus=SecKeychainGetStatus(keychain,&status)
    guard lockStatus==errSecSuccess else {throw KeychainStatusFailure(stage:"LOCK_STATUS",status:lockStatus)}
    guard status & SecKeychainStatus(kSecUnlockStateStatus) != 0 else {throw KeychainStatusFailure(stage:"LOCK_STATUS",status:lockStatus,failure:.locked)}
    let query:[String:Any]=[kSecClass as String:kSecClassGenericPassword,kSecAttrService as String:service,
        kSecAttrAccount as String:"__IMAP_USER__",kSecMatchSearchList as String:[keychain],
        kSecMatchLimit as String:kSecMatchLimitOne,kSecReturnData as String:true]
    var result:CFTypeRef?
    let code=SecItemCopyMatching(query as CFDictionary,&result)
    if code != errSecSuccess {throw KeychainStatusFailure(stage:"READ_APPROVED_ITEM",status:code)}
    guard code==errSecSuccess,let data=result as? Data,let password=String(data:data,encoding:.utf8), !password.isEmpty, data.count<=4096 else { throw BridgeFailure.unavailable }
    return password
}
struct KeychainStatusFailure:Error {
    let stage:String
    let status:OSStatus
    var failure:BridgeFailure?=nil
}
func outputStatus(_ code:String,_ stage:String,_ status:OSStatus) {
    let data=try! JSONSerialization.data(withJSONObject:["error":code,"stage":stage,"osStatus":status],options:[.sortedKeys])
    FileHandle.standardError.write(data);FileHandle.standardError.write(Data("\n".utf8))
}
func start(_ account: String) throws -> Int32 {
    let own=URL(fileURLWithPath:CommandLine.arguments[0]).standardizedFileURL.resolvingSymlinksInPath().path
    guard own==installedRoot+"/MailMcpBridge" else { throw BridgeFailure.installation }
    // All executable JS/dependencies/runtime hashes verified BEFORE any Keychain function.
    try verify(installedRoot)
    let password=try readPassword(account)
    outputStatus("KEYCHAIN_OK","READ_APPROVED_ITEM",0)
    let child=Process()
    child.executableURL=URL(fileURLWithPath:installedRoot+"/payload/node")
    child.arguments=[installedRoot+"/payload/src/backend-index.js"]
    child.environment=["PATH":"/usr/bin:/bin","MAIL_MCP_ACCOUNT":account,"MAIL_MCP_PASSWORD":password,"MAIL_MCP_HOST":"__IMAP_HOST__","MAIL_MCP_USER":"__IMAP_USER__","MAIL_MCP_START_UTC":"__START_UTC__","MAIL_MCP_TIME_ZONE":"__TIME_ZONE__"]
    child.currentDirectoryURL=URL(fileURLWithPath:installedRoot+"/payload")
    child.standardInput=FileHandle.standardInput; child.standardOutput=FileHandle.standardOutput
    child.standardError=FileHandle.nullDevice
    try child.run()
    let sources=[SIGINT,SIGTERM].map { number -> DispatchSourceSignal in
        signal(number,SIG_IGN)
        let source=DispatchSource.makeSignalSource(signal:number,queue:DispatchQueue.global())
        source.setEventHandler { if child.isRunning { child.terminate() } }
        source.resume(); return source
    }
    defer { sources.forEach { $0.cancel() } }
    child.waitUntilExit(); return child.terminationStatus
}
let approvedAccounts=["primary"]
func itemChecks(_ accounts:[String],stopOnFailure:Bool=false,read:(String)throws->String)->[[String:Any]] {
    var records:[[String:Any]]=[];var stopped=false
    for account in accounts {
        if stopped {records.append(["account":account,"error":"NOT_ATTEMPTED"]);continue}
        do {_ = try read(account);records.append(["account":account,"error":"KEYCHAIN_OK","osStatus":0,"stage":"READ_APPROVED_ITEM"])}
        catch let problem as KeychainStatusFailure {records.append(["account":account,"error":(problem.failure ?? keychainFailure(problem.status)).rawValue,"osStatus":problem.status,"stage":problem.stage]);stopped=stopOnFailure}
        catch {records.append(["account":account,"error":(error as? BridgeFailure)?.rawValue ?? "KEYCHAIN_UNAVAILABLE"]);stopped=stopOnFailure}
    }
    return records
}
func publicIdentity()throws->String {
    var code:SecStaticCode?
    guard SecStaticCodeCreateWithPath(URL(fileURLWithPath:installedRoot+"/MailMcpBridge") as CFURL,[],&code)==errSecSuccess,let code else {throw BridgeFailure.integrity}
    var info:CFDictionary?
    guard SecCodeCopySigningInformation(code,SecCSFlags(rawValue:kSecCSSigningInformation),&info)==errSecSuccess,
          let values=info as? [String:Any],let hash=values[kSecCodeInfoUnique as String] as? Data else {throw BridgeFailure.integrity}
    return hash.map {String(format:"%02x",$0)}.joined()
}
enum TerminalConfirmationFailure:String,Error {
    case tty="USER_TERMINAL_REQUIRED"
    case cancelled="USER_CONFIRMATION_CANCELLED"
    case invalid="USER_CONFIRMATION_INVALID"
}
func terminalPolicy(isTerminal:Bool,line:String?)->Bool {isTerminal && line==""}
func terminalConfirmation()throws {
    guard isatty(STDIN_FILENO)==1 && isatty(STDOUT_FILENO)==1 else {throw TerminalConfirmationFailure.tty}
    var buffer=[CChar](repeating:0,count:65)
    defer {for i in buffer.indices {buffer[i]=0}}
    let accepted=buffer.withUnsafeMutableBufferPointer {pointer in
        readpassphrase("Enter only to continue; DO NOT enter any password. Ctrl+C cancels: ",pointer.baseAddress,pointer.count,RPP_ECHO_OFF|RPP_REQUIRE_TTY) != nil
    }
    guard accepted else {throw TerminalConfirmationFailure.cancelled}
    guard terminalPolicy(isTerminal:true,line:buffer[0]==0 ? "":"NONEMPTY") else {throw TerminalConfirmationFailure.invalid}

}
do {
    guard CommandLine.arguments.count==2 else {throw BridgeFailure.input}
    let argument=CommandLine.arguments[1]
    if argument=="--self-test-error-codes" {
        precondition(keychainFailure(errSecAuthFailed) == .authFailed)
        precondition(keychainFailure(errSecInteractionNotAllowed) == .interaction)
        precondition(keychainFailure(errSecInteractionRequired) == .interaction)
        precondition(keychainFailure(errSecItemNotFound) == .missing)
        print("KEYCHAIN_ERROR_CLASSIFICATION_OK");exit(0)
    }
    if argument=="--self-test-terminal-policy" {
        precondition(terminalPolicy(isTerminal:true,line:""))
        precondition(!terminalPolicy(isTerminal:false,line:""))
        precondition(!terminalPolicy(isTerminal:true,line:nil))
        precondition(!terminalPolicy(isTerminal:true,line:"synthetic-sensitive-never-output"))
        print("TERMINAL_CONFIRMATION_POLICY_OK");exit(0)
    }
    if argument=="--self-test-nontty" {
        guard isatty(STDIN_FILENO)==0 && isatty(STDOUT_FILENO)==0 else {print("PIPE_ONLY_SELFTEST");exit(1)}
        do {try terminalConfirmation();exit(1)}catch TerminalConfirmationFailure.tty {print("NONTTY_REJECTED_BEFORE_KEYCHAIN");exit(0)}
    }
    if argument=="--verify-stage" {try verify(stageRoot);print("RELEASE_INTEGRITY_OK");exit(0)}
    if argument=="--verify-installed" {try verify(installedRoot);print("RELEASE_INTEGRITY_OK");exit(0)}
    if argument=="--user-authorize" || argument=="--keychain-check" {
        let own=URL(fileURLWithPath:CommandLine.arguments[0]).standardizedFileURL.resolvingSymlinksInPath().path
        guard own==installedRoot+"/MailMcpBridge" else {throw BridgeFailure.installation}
        try verify(installedRoot)
        let interactive=argument=="--user-authorize"
        if interactive {
            let identity=try publicIdentity()
            let info="USER_AUTHORIZATION_READY\n프로그램: MailMcpBridge\ncodehash: \(identity)\n대상: __ITEM_LABEL__\n이 기존 항목의 macOS 승인창만 사용합니다. 보안 암호는 macOS 창에서만 사용자 직접 입력하세요. 원래 메일 암호를 입력/변경하지 않습니다. 메일 서버에는 연결하지 않습니다.\n"
            FileHandle.standardOutput.write(Data(info.utf8))
            try terminalConfirmation()
            FileHandle.standardOutput.write(Data("USER_CONFIRMED_SYSTEM_KEYCHAIN_UI_ONLY\n".utf8))
        }
        let records=itemChecks(approvedAccounts,stopOnFailure:interactive) {account in try readPassword(account,allowInteraction:interactive)}
        let allOK=records.allSatisfy {($0["error"] as? String)=="KEYCHAIN_OK"}
        let data=try JSONSerialization.data(withJSONObject:["status":allOK ? "KEYCHAIN_READ_STAGE_OK":"KEYCHAIN_READ_STAGE_INCOMPLETE","interactive":interactive,"items":records],options:[.sortedKeys])
        FileHandle.standardOutput.write(data);print("")
        exit(allOK ? 0:1)
    }
    guard argument=="primary" else {throw BridgeFailure.input}
    exit(try start(argument))
} catch {
    if let problem=error as? KeychainStatusFailure {
        outputStatus((problem.failure ?? keychainFailure(problem.status)).rawValue,problem.stage,problem.status)
    } else {
        FileHandle.standardError.write(Data((((error as? BridgeFailure)?.rawValue ?? (error as? TerminalConfirmationFailure)?.rawValue ?? "INTEGRITY_REJECTED")+"\n").utf8))
    }
    exit(1)
}
