import Foundation

enum Failure: String, Error {
    case arguments = "INPUT_REJECTED"
    case integrity = "INTEGRITY_REJECTED"
    case keychain = "KEYCHAIN_UNAVAILABLE"
    case missing = "SETUP_REQUIRED"
    case exists = "ALREADY_CONFIGURED"
    case cancelled = "USER_CANCELLED"
    case credential = "CREDENTIAL_REJECTED"
    case profile = "PROFILE_REJECTED"
    case runtime = "RUNTIME_UNAVAILABLE"
    case discovery = "DISCOVERY_FAILED"
}

enum Command: Equatable {
    case server, setup(Boundary), confirmExisting, repair, remove

    init(_ arguments: [String]) throws {
        switch arguments {
        case []: self = .server
        case ["--repair"]: self = .repair
        case ["--confirm-existing"]: self = .confirmExisting
        case ["--remove-credential"]: self = .remove
        default:
            guard arguments.count == 2, arguments[0] == "--setup",
                  arguments[1].range(of: #"\A[A-Za-z0-9_-]{1,2048}\z"#, options: .regularExpression) != nil
            else { throw Failure.arguments }
            let scope = arguments[1].replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
            guard let bytes = Data(base64Encoded: scope + String(repeating: "=", count: (4 - scope.count % 4) % 4)),
                  bytes.count <= 1024, bytes.base64EncodedString().replacingOccurrences(of: "=", with: "") == scope,
                  let fields = try? JSONSerialization.jsonObject(with: bytes) as? [String: Any],
                  Set(fields.keys) == ["date", "timeZone", "utc"],
                  let boundary = try? JSONDecoder().decode(Boundary.self, from: bytes)
            else { throw Failure.arguments }
            self = .setup(boundary)
        }
    }
}

struct Boundary: Codable, Equatable {
    let date, utc: String?
    let timeZone: String

    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        date = try fields.decode(String?.self, forKey: .date)
        utc = try fields.decode(String?.self, forKey: .utc)
        timeZone = try fields.decode(String.self, forKey: .timeZone)
        if let date, let utc {
            guard !date.isEmpty, !utc.isEmpty, !timeZone.isEmpty else { throw Failure.profile }
        } else if date != nil || utc != nil || timeZone != "UTC" {
            throw Failure.profile
        }
    }

    func encode(to encoder: Encoder) throws {
        var fields = encoder.container(keyedBy: CodingKeys.self)
        try fields.encode(date, forKey: .date)
        try fields.encode(utc, forKey: .utc)
        try fields.encode(timeZone, forKey: .timeZone)
    }

    enum CodingKeys: String, CodingKey { case date, timeZone, utc }
}

struct Profile: Codable, Equatable {
    let username, uidValidity: String
    let startBoundary: Boundary

    init(line: Data) throws {
        guard line.last == 10, !line.dropLast().contains(10),
              let profile = try? JSONDecoder().decode(Self.self, from: line),
              profile.uidValidity.range(of: #"\A[1-9][0-9]{0,19}\z"#, options: .regularExpression) != nil
        else { throw Failure.profile }
        self = profile
    }
}

struct Credential: Codable {
    let password: String
    let profile: Profile
}

struct Input {
    let username, password: String

    func envelope(_ profile: Profile?) throws -> Data {
        guard !username.isEmpty, username.utf8.count <= 254, !password.isEmpty, password.utf16.count <= 4096,
              !password.contains(where: { $0.isNewline || $0 == "\0" })
        else { throw Failure.credential }
        let encoded: Any
        if let profile {
            encoded = try JSONSerialization.jsonObject(with: JSONEncoder().encode(profile))
        } else {
            encoded = NSNull()
        }
        var data = try JSONSerialization.data(withJSONObject: [
            "username": username, "password": password, "profile": encoded
        ])
        data.append(10)
        guard data.count <= 16384 else { throw Failure.credential }
        return data
    }
}

func launch(_ arguments: [String], environment: [String: String], verify: () throws -> Void,
            load: () throws -> Credential?, prompt: (String?) throws -> Input,
            confirm: (Command, Profile) -> Bool,
            run: ([String], Data) throws -> Data, save: (Credential?) throws -> Void) throws {
    let command = try Command(arguments)
    for (key, value) in environment {
        if key == "MAIL_MCP_REGISTRATION", UUID(uuidString: value) != nil { continue }
        if key.hasPrefix("NODE_") || key.hasPrefix("MAIL_MCP_") || key.hasPrefix("DYLD_") {
            throw Failure.integrity
        }
    }
    try verify()
    let current = try load()
    let input: Input
    switch command {
    case .remove:
        guard let current else { return }
        guard confirm(command, current.profile) else { throw Failure.cancelled }
        try save(nil)
        return
    case .confirmExisting:
        guard let current else { throw Failure.missing }
        guard confirm(command, current.profile) else { throw Failure.cancelled }
        return
    case .server:
        guard let current else { throw Failure.missing }
        input = Input(username: current.profile.username, password: current.password)
    case .setup:
        guard current == nil else { throw Failure.exists }
        input = try prompt(nil)
    case .repair:
        guard let current else { throw Failure.missing }
        input = try prompt(current.profile.username)
        guard input.username == current.profile.username else { throw Failure.credential }
    }
    let output = try run(arguments, input.envelope(current?.profile))
    if command == .server { return }
    let discovered = try Profile(line: output)
    if case let .setup(boundary) = command, discovered.startBoundary != boundary { throw Failure.profile }
    guard discovered.username == input.username, current == nil || discovered == current?.profile
    else { throw Failure.profile }
    guard confirm(command, discovered) else { throw Failure.cancelled }
    try save(Credential(password: input.password, profile: discovered))
}
