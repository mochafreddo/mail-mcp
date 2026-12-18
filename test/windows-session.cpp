#include "../native/windows/session.h"
#include <cassert>
#include <string_view>

const Credential prior{{L"employee@example.invalid", L"synthetic"}, L"generation-1"};

struct Fixture {
    std::optional<Credential> item = prior;
    const char* fail = "";
    bool confirmed = true;
    bool locked = false;
    int reads = 0, starts = 0, writes = 0, removals = 0;
    Login supplied{prior.login.username, L"replacement"};
    std::wstring reply = prior.profile;

    void step(std::string_view stage) { if (stage == fail) throw fail; }
    void verify() { step("integrity"); }
    void lockChanges() { locked = true; }
    auto read() { ++reads; step("denied"); return item; }
    Login prompt() { step("cancel"); return supplied; }
    bool confirmExisting(const std::wstring& name, const std::wstring& profile) {
        assert(locked && name == prior.login.username && profile == prior.profile);
        return confirmed;
    }
    bool confirmRemoval(const std::wstring& name) { assert(name == prior.login.username); return confirmed; }
    void remove() { assert(locked); ++removals; item.reset(); }
    void write(const Credential& next) { assert(locked); ++writes; item = next; }
    std::wstring exchange(const Command& cmd, const Credential& value) {
        ++starts;
        assert(value.profile == (cmd.mode == Mode::setup ? L"null" : prior.profile));
        assert(value.login.password == (cmd.mode == Mode::server ? item->login.password : supplied.password));
        step("password");
        step("interrupted");
        return reply;
    }
};

template<class F>
void rejects(F f, std::string_view code) {
    try { f(); assert(false); } catch (const char* actual) { assert(actual == code); }
}

int main() {
    auto setup = parse({L"--setup", L"e30"});
    auto confirm = parse({L"--confirm-existing"});
    rejects([] { parse({L"--confirm-existing", L"another"}); }, "COMMAND_REJECTED");
    auto repair = parse({L"--repair"});
    auto remove = parse({L"--remove-credential"});
    rejects([] { parse({L"--repair", L"another"}); }, "COMMAND_REJECTED");
    rejects([] { parse({L"--setup", L"a b"}); }, "COMMAND_REJECTED");
    rejects([] { parse({L"--require"}); }, "COMMAND_REJECTED");
    checkPeer(100, 100, true);
    rejects([] { checkPeer(0, 0, true); }, "PIPE_REJECTED");
    rejects([] { checkPeer(100, 101, true); }, "PIPE_REJECTED");
    rejects([] { checkPeer(100, 100, false); }, "PIPE_REJECTED");
    for (auto cmd : {setup, confirm, repair, parse({})}) {
        Fixture os;
        rejects([&] { runDesktop(os, cmd); }, "APPLICATION_ISOLATION_REQUIRED");
        assert(!os.reads && !os.locked && !os.starts && !os.writes && !os.removals);
    }
    Fixture legacy;
    runDesktop(legacy, remove);
    assert(legacy.reads == 1 && legacy.removals == 1 && !legacy.item);
    for (auto cmd : {setup, confirm, repair, remove, parse({})}) {
        Fixture os;
        os.fail = "integrity";
        rejects([&] { run(os, cmd); }, "integrity");
        assert(!os.reads && !os.starts && !os.removals);
    }
    for (auto failure : {"denied", "cancel", "password", "interrupted"}) {
        Fixture os;
        os.fail = failure;
        rejects([&] { run(os, repair); }, failure);
        assert(!os.writes && !os.removals && os.item->login.password == prior.login.password);
        os.item.reset();
        rejects([&] { run(os, setup); }, failure);
        assert(!os.item);
    }
    Fixture os;
    rejects([&] { run(os, setup); }, "ALREADY_CONFIGURED");
    os.fail = "cancel";
    os.confirmed = false;
    rejects([&] { run(os, confirm); }, "USER_CANCELLED");
    os.confirmed = true;
    run(os, confirm);
    assert(!os.starts && !os.writes && !os.removals);
    os.fail = "";
    os.supplied.username = L"other@example.invalid";
    rejects([&] { run(os, repair); }, "ACCOUNT_MISMATCH");
    assert(!os.starts);
    os.supplied.username = prior.login.username;
    os.reply = L"generation-2";
    rejects([&] { run(os, repair); }, "PROFILE_MISMATCH");
    assert(!os.writes);
    os.reply = prior.profile;
    run(os, repair);
    assert(os.writes == 1 && os.item->profile == prior.profile && os.item->login.password == L"replacement");
    os.confirmed = false;
    rejects([&] { run(os, remove); }, "USER_CANCELLED");
    assert(!os.removals);
    os.confirmed = true;
    run(os, remove);
    run(os, remove);
    assert(!os.item && os.removals == 1);
    rejects([&] { run(os, parse({})); }, "SETUP_REQUIRED");
    rejects([&] { run(os, confirm); }, "SETUP_REQUIRED");
    run(os, setup);
    run(os, parse({}));
    assert(os.starts == 4 && os.writes == 2 && os.item->profile == prior.profile);
}
