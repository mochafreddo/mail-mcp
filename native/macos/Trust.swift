import Foundation
import Security

let bundleID = "com.mochafreddo.mail-mcp.employee"

func verifyInstallation(root: String, team: String) throws {
    guard getuid() != 0, geteuid() == getuid(), Bundle.main.bundlePath == root,
          Bundle.main.executablePath == root + "/Contents/MacOS/MailMCP"
    else { throw Failure.integrity }
    let certificate = "anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = \"\(team)\""
    var requirement: SecRequirement?
    var code: SecCode?
    var installed: SecStaticCode?
    let checks = SecCSFlags(rawValue: kSecCSStrictValidate | kSecCSCheckAllArchitectures | kSecCSCheckNestedCode)
    guard SecRequirementCreateWithString("identifier \"\(bundleID)\" and \(certificate)" as CFString, [], &requirement) == errSecSuccess,
          let requirement, SecCodeCopySelf([], &code) == errSecSuccess, let code,
          SecCodeCheckValidity(code, [], requirement) == errSecSuccess,
          SecStaticCodeCreateWithPath(URL(fileURLWithPath: root) as CFURL, [], &installed) == errSecSuccess,
          let installed, SecStaticCodeCheckValidity(installed, checks, requirement) == errSecSuccess
    else { throw Failure.integrity }
    let resources = root + "/Contents/Resources"
    let nodeURL = URL(fileURLWithPath: resources + "/node")
    var node: SecStaticCode?
    var nodeRequirement: SecRequirement?
    guard SecRequirementCreateWithString("identifier \"\(bundleID).node\" and \(certificate)" as CFString, [], &nodeRequirement) == errSecSuccess,
          let nodeRequirement, SecStaticCodeCreateWithPath(nodeURL as CFURL, [], &node) == errSecSuccess,
          let node, SecStaticCodeCheckValidity(node, checks, nodeRequirement) == errSecSuccess,
          access(nodeURL.path, X_OK) == 0, access(resources + "/app/src/employee.js", R_OK) == 0
    else { throw Failure.integrity }
    var path = URL(fileURLWithPath: root)
    while path.path != "/" {
        try checkOwnership(path)
        path.deleteLastPathComponent()
    }
    var failed = false
    guard let files = FileManager.default.enumerator(at: URL(fileURLWithPath: root),
        includingPropertiesForKeys: nil, errorHandler: { _, _ in failed = true; return false })
    else { throw Failure.integrity }
    for case let entry as URL in files { try checkOwnership(entry) }
    if failed { throw Failure.integrity }
}

private func checkOwnership(_ url: URL) throws {
    var info = stat()
    guard lstat(url.path, &info) == 0, info.st_uid == 0, info.st_mode & 0o022 == 0,
          access(url.path, W_OK) != 0 && errno == EACCES,
          info.st_mode & S_IFMT == S_IFDIR || (info.st_mode & S_IFMT == S_IFREG && info.st_nlink == 1)
    else { throw Failure.integrity }
}

struct Vault {
    let team: String
    private var revision: Data?

    init(team: String) {
        self.team = team
    }

    private var item: [CFString: Any] {
        [kSecUseDataProtectionKeychain: true, kSecClass: kSecClassGenericPassword,
         kSecAttrAccessGroup: team + "." + bundleID, kSecAttrService: bundleID,
         kSecAttrAccount: "primary", kSecAttrSynchronizable: false]
    }

    mutating func load() throws -> Credential? {
        var search = item
        search[kSecReturnData] = true
        search[kSecReturnAttributes] = true
        search[kSecMatchLimit] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(search as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let fields = result as? [CFString: Any],
              let version = fields[kSecAttrGeneric] as? Data,
              let data = fields[kSecValueData] as? Data,
              let value = try? JSONDecoder().decode(Credential.self, from: data)
        else { throw Failure.keychain }
        revision = version
        return value
    }

    func save(_ credential: Credential?) throws {
        var search = item
        if let revision { search[kSecAttrGeneric] = revision }
        let status: OSStatus
        if let credential {
            let update: [CFString: Any] = [kSecValueData: try JSONEncoder().encode(credential),
                kSecAttrGeneric: Data(UUID().uuidString.utf8)]
            if revision == nil {
                search[kSecAttrAccessible] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
                status = SecItemAdd(search.merging(update) { _, new in new } as CFDictionary, nil)
            } else {
                status = SecItemUpdate(search as CFDictionary, update as CFDictionary)
            }
        } else {
            guard revision != nil else { throw Failure.missing }
            status = SecItemDelete(search as CFDictionary)
        }
        guard status == errSecSuccess else { throw Failure.keychain }
    }
}
