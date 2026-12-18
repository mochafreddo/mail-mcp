#pragma once
#include "session.h"
#include <map>
#include <mutex>

struct Binding {
    std::wstring employeeSid;
    std::wstring clientIdentity;
    std::wstring release;
    bool operator==(const Binding&) const = default;
};

struct Admission {
    bool serviceIdentity = false;
    bool privateVault = false;
    bool verifiedChannel = false;
    bool isolatedCaller = false;
    std::optional<Mode> approvedOperation;
    bool protectedWorker = false;
    Binding observed;
    Binding approved;
};

class DemandBroker {
    std::mutex mutex;
    std::size_t active = 0;
    struct Usage {
        std::size_t count = 0;
        bool changing = false;
    };
    std::map<std::wstring, Usage> users;
    bool closed = false;

    struct Connection {
        DemandBroker& owner;
        std::wstring sid;

        explicit Connection(DemandBroker& service) : owner(service) {
            std::lock_guard guard(owner.mutex);
            require(!owner.closed, "SERVICE_STOPPED");
            ++owner.active;
        }
        Connection(const Connection&) = delete;

        void admit(const std::wstring& employee, Mode mode) {
            std::lock_guard guard(owner.mutex);
            auto& usage = owner.users[employee];
            require(!usage.changing && (!usage.count || mode == Mode::server), "SERVICE_BUSY");
            sid = employee;
            usage.changing = mode != Mode::server;
            ++usage.count;
        }

        ~Connection() {
            std::lock_guard guard(owner.mutex);
            if (!sid.empty() && --owner.users.at(sid).count == 0) owner.users.erase(sid);
            if (--owner.active == 0) owner.closed = true;
        }
    };

public:
    void expireStartup() {
        std::lock_guard guard(mutex);
        if (!active) closed = true;
    }

    bool stopped() {
        std::lock_guard guard(mutex);
        return closed;
    }

    template<class Windows>
    void dispatch(Windows& os, const Command& cmd) {
        Connection connection(*this);
        const auto evidence = os.admission(cmd);
        require(evidence.serviceIdentity && evidence.privateVault && evidence.verifiedChannel &&
                evidence.isolatedCaller && evidence.approvedOperation == cmd.mode && evidence.protectedWorker &&
                !evidence.observed.employeeSid.empty() && !evidence.observed.clientIdentity.empty() &&
                !evidence.observed.release.empty() && evidence.observed == evidence.approved,
                "APPLICATION_ISOLATION_REQUIRED");
        connection.admit(evidence.observed.employeeSid, cmd.mode);
        auto& session = os.sessionFor(connection.sid);
        run(session, cmd);
    }
};
