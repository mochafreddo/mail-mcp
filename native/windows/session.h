#pragma once
#include <optional>
#include <string>
#include <utility>
#include <vector>

enum class Mode { server, setup, confirmExisting, repair, remove };
struct Command {
    Mode mode;
    std::wstring scope;
};

struct Login {
    std::wstring username;
    std::wstring password;
};

struct Credential {
    Login login;
    std::wstring profile;
};

inline void require(bool ok, const char* code) {
    if (!ok) throw code;
}

inline Command parse(const std::vector<std::wstring>& args) {
    if (args.empty()) return {Mode::server, {}};
    if (args.size() == 1 && args[0] == L"--confirm-existing") return {Mode::confirmExisting, {}};
    if (args.size() == 1 && args[0] == L"--repair") return {Mode::repair, {}};
    if (args.size() == 1 && args[0] == L"--remove-credential") return {Mode::remove, {}};
    if (args.size() == 2 && args[0] == L"--setup") {
        const auto& scope = args[1];
        if (!scope.empty() && scope.size() <= 4096 && scope.size() % 4 != 1 &&
            scope.find_first_not_of(L"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_") == std::wstring::npos)
            return {Mode::setup, scope};
    }
    throw "COMMAND_REJECTED";
}

inline void checkPeer(unsigned long expected, unsigned long observed, bool running) {
    require(expected != 0 && expected == observed && running, "PIPE_REJECTED");
}

template<class Windows>
void run(Windows& os, const Command& cmd) {
    os.verify();
    if (cmd.mode != Mode::server) os.lockChanges();
    auto saved = os.read();
    if (cmd.mode == Mode::remove) {
        if (saved) {
            require(os.confirmRemoval(saved->login.username), "USER_CANCELLED");
            os.remove();
        }
        return;
    }
    if (cmd.mode == Mode::setup) {
        require(!saved, "ALREADY_CONFIGURED");
    } else {
        require(saved.has_value(), "SETUP_REQUIRED");
    }
    if (cmd.mode == Mode::confirmExisting) {
        require(os.confirmExisting(saved->login.username, saved->profile), "USER_CANCELLED");
        return;
    }
    if (cmd.mode == Mode::server) {
        os.exchange(cmd, *saved);
        return;
    }
    auto login = os.prompt();
    require(!saved || login.username == saved->login.username, "ACCOUNT_MISMATCH");
    Credential next{std::move(login), saved ? saved->profile : L"null"};
    auto discovered = os.exchange(cmd, next);
    require(!saved || saved->profile == discovered, "PROFILE_MISMATCH");
    next.profile = std::move(discovered);
    os.write(next);
}

template<class Windows>
void runDesktop(Windows& os, const Command& cmd) {
    // Generic credentials remain readable by other desktop apps in the same logon session.
    require(cmd.mode == Mode::remove, "APPLICATION_ISOLATION_REQUIRED");
    run(os, cmd);
}
