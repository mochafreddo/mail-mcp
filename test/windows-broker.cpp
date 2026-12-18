#include "../native/windows/broker.h"
#include <cassert>
#include <functional>
#include <map>
#include <thread>
#include <string_view>

struct Session {
    Binding owner{L"employee", L"client", L"1.0.0"};
    Admission facts{true, true, true, true, Mode::server, true, owner, owner};
    Admission admission(const Command&) { return facts; }
    std::optional<Credential> item = Credential{{L"employee@example.invalid", L"synthetic"}, L"profile"};
    Login supplied;
    Login used;
    std::map<std::wstring, Session>* employees = nullptr;
    Session& sessionFor(const std::wstring& sid) {
        return employees ? employees->at(sid) : *this;
    }
    std::function<void()> duringRead;
    std::function<void()> duringRemoval;
    int reads = 0, writes = 0, prompts = 0, starts = 0, removals = 0;
    bool failVerification = false;
    void verify() { require(!failVerification, "INTEGRITY_REJECTED"); }
    void lockChanges() {}
    std::optional<Credential> read() {
        ++reads;
        return item;
    }
    Login prompt() { ++prompts; return supplied; }
    bool confirmExisting(const std::wstring&, const std::wstring&) { ++prompts; return true; }
    bool confirmRemoval(const std::wstring&) {
        ++prompts;
        if (duringRemoval) duringRemoval();
        return true;
    }
    void remove() { ++removals; item.reset(); }
    void write(const Credential& next) { ++writes; item = next; }
    std::wstring exchange(const Command&, const Credential& value) {
        used = value.login;
        ++starts;
        if (duringRead) duringRead();
        return L"profile";
    }
};

template<class F>
void denied(F f, std::string_view code) {
    try { f(); assert(false); } catch (const char* reason) { assert(reason == code); }
}

int main() {
    const auto read = parse({});
    const auto remove = parse({L"--remove-credential"});
    for (auto cmd : {read, remove, parse({L"--setup", L"e30"}), parse({L"--repair"}), parse({L"--confirm-existing"})}) {
        for (auto field : {&Admission::serviceIdentity, &Admission::privateVault, &Admission::verifiedChannel,
                           &Admission::isolatedCaller, &Admission::protectedWorker}) {
            Session os;
            os.facts.approvedOperation = cmd.mode;
            os.facts.*field = false;
            DemandBroker broker;
            denied([&]{ broker.dispatch(os, cmd); }, "APPLICATION_ISOLATION_REQUIRED");
            assert(broker.stopped());
            assert(!os.reads && !os.prompts && !os.starts && !os.writes && !os.removals);
        }
    }
    for (auto field : {&Binding::employeeSid, &Binding::clientIdentity, &Binding::release}) {
        for (bool empty : {false, true}) {
            Session os;
            os.facts.observed.*field = empty ? L"" : L"other";
            if (empty) os.facts.approved.*field = L"";
            DemandBroker broker;
            denied([&]{ broker.dispatch(os, read); }, "APPLICATION_ISOLATION_REQUIRED");
            assert(!os.reads && !os.starts && broker.stopped());
        }
    }
    std::map<std::wstring, Session> employees;
    Session caller;
    caller.employees = &employees;
    auto request = [&](const std::wstring& sid, Command cmd) {
        caller.facts.approved.employeeSid = caller.facts.observed.employeeSid = sid;
        caller.facts.approvedOperation = cmd.mode;
        DemandBroker instance;
        instance.dispatch(caller, cmd);
        assert(instance.stopped());
    };
    auto checkRead = [&](const std::wstring& sid, const std::wstring& password) {
        auto& user = employees.at(sid);
        auto& other = employees.at(sid == L"one" ? L"two" : L"one");
        const int before = user.starts, otherBefore = other.starts;
        user.used = {};
        request(sid, read);
        assert(user.starts == before + 1 && other.starts == otherBefore);
        assert(user.used.username == sid + L"@example.invalid" && user.used.password == password);
    };
    for (std::wstring sid : {L"one", L"two"}) {
        auto& user = employees[sid];
        user.item.reset();
        user.supplied = {sid + L"@example.invalid", sid + L"-initial"};
        request(sid, parse({L"--setup", L"e30"}));
    }
    checkRead(L"one", L"one-initial");
    checkRead(L"two", L"two-initial");
    for (std::wstring sid : {L"one", L"two"}) {
        auto& user = employees.at(sid);
        user.supplied.password = sid + L"-updated";
        request(sid, parse({L"--repair"}));
        checkRead(sid, sid + L"-updated");
        request(sid, remove);
        assert(!user.item && user.removals == 1 && user.writes == 2);
        denied([&]{ request(sid, read); }, "SETUP_REQUIRED");
        if (sid == L"one") {
            checkRead(L"two", L"two-initial");
        }
    }
    assert(!caller.reads && !caller.starts && !caller.writes && !caller.removals);

    Session late;
    DemandBroker idle;
    idle.expireStartup();
    denied([&]{ idle.dispatch(late, read); }, "SERVICE_STOPPED");
    assert(!late.reads && idle.stopped());

    Session wrongMode;
    DemandBroker unauthorized;
    denied([&]{ unauthorized.dispatch(wrongMode, remove); }, "APPLICATION_ISOLATION_REQUIRED");
    assert(!wrongMode.reads && !wrongMode.removals);

    Session outer, inner;
    DemandBroker service;
    outer.duringRead = [&] {
        service.expireStartup();
        std::thread other([&]{ service.dispatch(inner, read); });
        other.join();
        assert(!service.stopped());
        Session second;
        second.facts.observed.employeeSid = second.facts.approved.employeeSid = L"second";
        second.facts.approvedOperation = Mode::remove;
        service.dispatch(second, remove);
        assert(second.removals == 1 && !service.stopped());
        second.facts.approvedOperation = Mode::server;
        denied([&]{ service.dispatch(second, read); }, "SETUP_REQUIRED");
        assert(second.reads == 2);
        inner.facts.approvedOperation = Mode::remove;
        denied([&]{ service.dispatch(inner, remove); }, "SERVICE_BUSY");
        inner.facts.approvedOperation = Mode::server;
        assert(inner.reads == 1 && !inner.removals);
    };
    service.dispatch(outer, read);
    assert(service.stopped() && outer.starts == 1 && inner.starts == 1);
    denied([&]{ service.dispatch(outer, read); }, "SERVICE_STOPPED");
    assert(outer.reads == 1);

    DemandBroker restart;
    inner.failVerification = true;
    denied([&]{ restart.dispatch(inner, read); }, "INTEGRITY_REJECTED");
    assert(restart.stopped() && inner.reads == 1);

    Session maintenance, concurrent;
    maintenance.facts.approvedOperation = Mode::remove;
    DemandBroker exclusive;
    maintenance.duringRemoval = [&] {
        denied([&]{ exclusive.dispatch(concurrent, read); }, "SERVICE_BUSY");
        assert(!concurrent.reads && !concurrent.starts);
        concurrent.facts.observed.employeeSid = concurrent.facts.approved.employeeSid = L"other";
        exclusive.dispatch(concurrent, read);
        assert(concurrent.starts == 1);
    };
    exclusive.dispatch(maintenance, remove);
    assert(exclusive.stopped() && maintenance.removals == 1);

    DemandBroker interrupted;
    outer.duringRead = []{ throw "INTERRUPTED"; };
    denied([&]{ interrupted.dispatch(outer, read); }, "INTERRUPTED");
    assert(interrupted.stopped() && !outer.writes);
}
