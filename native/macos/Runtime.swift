import Darwin
import Foundation

func runNode(resources: String, arguments: [String], envelope: Data) throws -> Data {
    guard (0...2).allSatisfy({ fcntl(Int32($0), F_GETFD) >= 0 }) else { throw Failure.runtime }
    let input = Pipe()
    let output = arguments.isEmpty ? nil : Pipe()
    let node = resources + "/node"
    let app = resources + "/app"
    let options = [node, "--disable-sigusr1", "--no-global-search-paths", "--no-addons",
                   "--disable-warning=ExperimentalWarning",
                   "--permission", "--allow-net", "--allow-fs-read=" + app,
                   app + "/src/employee.js"] + arguments
    var argv = options.map { strdup($0) } + [nil]
    var env = [strdup("PATH=/usr/bin:/bin"), nil]
    defer {
        argv.forEach { free($0) }
        env.forEach { free($0) }
    }
    var actions: posix_spawn_file_actions_t?
    var attributes: posix_spawnattr_t?
    guard posix_spawn_file_actions_init(&actions) == 0 else { throw Failure.runtime }
    defer { posix_spawn_file_actions_destroy(&actions) }
    guard posix_spawnattr_init(&attributes) == 0 else { throw Failure.runtime }
    defer { posix_spawnattr_destroy(&attributes) }
    guard !argv.dropLast().contains(nil), env[0] != nil,
          posix_spawnattr_setflags(&attributes, Int16(POSIX_SPAWN_CLOEXEC_DEFAULT)) == 0,
          posix_spawn_file_actions_addchdir_np(&actions, app) == 0,
          posix_spawn_file_actions_addinherit_np(&actions, STDIN_FILENO) == 0,
          posix_spawn_file_actions_addinherit_np(&actions, STDOUT_FILENO) == 0,
          posix_spawn_file_actions_addinherit_np(&actions, STDERR_FILENO) == 0,
          posix_spawn_file_actions_adddup2(&actions, input.fileHandleForReading.fileDescriptor, 3) == 0
    else { throw Failure.runtime }
    if let output {
        guard posix_spawn_file_actions_adddup2(&actions, output.fileHandleForWriting.fileDescriptor, 4) == 0
        else { throw Failure.runtime }
    }
    var pid: pid_t = 0
    guard posix_spawn(&pid, node, &actions, &attributes, &argv, &env) == 0 else { throw Failure.runtime }
    let child = pid
    let forwarded = [SIGINT, SIGTERM, SIGHUP]
    let sources = forwarded.map { number in
        signal(number, SIG_IGN)
        let source = DispatchSource.makeSignalSource(signal: number, queue: .global())
        source.setEventHandler { kill(child, number) }
        source.resume()
        return source
    }
    defer {
        sources.forEach { $0.cancel() }
        forwarded.forEach { signal($0, SIG_DFL) }
    }
    signal(SIGPIPE, SIG_IGN)
    var status: Int32 = 0
    var response = Data()
    do {
        try input.fileHandleForReading.close()
        try output?.fileHandleForWriting.close()
        try input.fileHandleForWriting.write(contentsOf: envelope)
        try input.fileHandleForWriting.close()
        if let output {
            while let data = try output.fileHandleForReading.read(upToCount: 4096), !data.isEmpty {
                response.append(data)
                guard response.count <= 4096 else { throw Failure.profile }
            }
        }
    } catch {
        kill(pid, SIGKILL)
        while waitpid(pid, &status, 0) == -1 && errno == EINTR {}
        throw Failure.runtime
    }
    while waitpid(pid, &status, 0) == -1 {
        if errno != EINTR { throw Failure.runtime }
    }
    guard status == 0 else { throw arguments.isEmpty ? Failure.runtime : Failure.discovery }
    return response
}
