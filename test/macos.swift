import Foundation

@main
struct TestLauncher {
    static func main() throws {
        let resources = CommandLine.arguments[1]
        let all = #"{"date":null,"timeZone":"UTC","utc":null}"#
        let setup = ["--setup", Data(all.utf8).base64EncodedString().replacingOccurrences(of: "=", with: "")]
        let repair = ["--repair"]
        let remove = ["--remove-credential"]
        let address = "test@example.invalid"
        var stored: Credential?
        var writes = 0
        var reads = 0
        var launched = 0
        func execute(_ arguments: [String], environment: [String: String] = [:], verified: Bool = true, denied: Bool = false,
                     approved: Bool = true, response: String? = nil, interrupted: Bool = false,
                     replacement: String = "replacement") throws {
            try launch(arguments, environment: environment, verify: {
                if !verified { throw Failure.integrity }
            }, load: {
                reads += 1
                if denied { throw Failure.keychain }
                return stored
            }, prompt: { fixed in
                if interrupted { throw Failure.cancelled }
                return Input(username: fixed ?? address, password: fixed == nil ? "synthetic" : replacement)
            }, confirm: { _, _ in approved }, run: { args, envelope in
                launched += 1
                if let response { return Data(response.utf8) }
                return try runNode(resources: resources, arguments: args, envelope: envelope)
            }, save: {
                stored = $0
                writes += 1
            })
        }
        func reject(_ failure: Failure, _ operation: () throws -> Void) throws {
            do {
                try operation()
                fatalError("unexpected success")
            } catch let error as Failure {
                precondition(error == failure)
            }
        }
        try reject(.integrity) { try execute([], verified: false) }
        for key in ["MAIL_MCP_ACCOUNT", "MAIL_MCP_CONFIG", "MAIL_MCP_REGISTRATION", "DYLD_INSERT_LIBRARIES", "NODE_OPTIONS"] {
            try reject(.integrity) { try execute([], environment: [key: "invalid"]) }
        }
        try reject(.arguments) { try execute(["--setup", "e30"]) }
        try reject(.arguments) { try execute(["--repair", address]) }
        precondition(reads == 0)
        try reject(.keychain) { try execute(setup, denied: true) }
        try reject(.missing) { try execute([]) }
        try reject(.missing) { try execute(repair) }
        precondition(launched == 0)
        try reject(.cancelled) { try execute(setup, approved: false) }
        precondition(stored == nil && writes == 0)
        try execute(setup)
        precondition(stored?.profile.username == address && stored?.profile.uidValidity == "123")
        try reject(.exists) { try execute(setup) }
        try reject(.cancelled) { try execute(["--confirm-existing"], approved: false) }
        try execute(["--confirm-existing"])
        precondition(writes == 1)
        try reject(.cancelled) { try execute(repair, interrupted: true) }
        try reject(.cancelled) { try execute(repair, approved: false) }
        try reject(.discovery) { try execute(repair, replacement: "wrong") }
        let valid = #"{"username":"test@example.invalid","uidValidity":"123","startBoundary":\#(all)}"# + "\n"
        let dated = #"{"date":"2026-01-01","timeZone":"UTC","utc":"2026-01-01T00:00:00.000Z"}"#
        for output in [valid + valid, "", String(valid.dropLast()),
                       valid.replacingOccurrences(of: address, with: "other@example.invalid"),
                       valid.replacingOccurrences(of: "123", with: "456"),
                       valid.replacingOccurrences(of: all, with: dated)] {
            try reject(.profile) { try execute(repair, response: output) }
        }
        precondition(writes == 1 && stored?.password == "synthetic")
        try execute(repair)
        precondition(writes == 2 && stored?.password == "replacement")
        try execute([], environment: ["MAIL_MCP_REGISTRATION": "11111111-2222-3333-4444-555555555555"])
        try reject(.cancelled) { try execute(remove, approved: false) }
        precondition(writes == 2 && stored != nil)
        try execute(remove)
        try execute(remove)
        precondition(writes == 3 && stored == nil)
        try reject(.profile) { try execute(setup, response: valid.replacingOccurrences(of: all, with: dated)) }
        try execute(setup, response: valid)
    }
}
