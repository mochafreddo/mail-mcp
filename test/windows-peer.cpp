#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#define _WIN32_WINNT 0x0A00
#include "../native/windows/pipe-peer.h"
#include <objbase.h>
#include <tlhelp32.h>
#include <cassert>
#include <string_view>

winrt::handle parentProcess() {
    winrt::handle snapshot(CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0));
    PROCESSENTRY32W entry{};
    entry.dwSize = sizeof entry;
    winrt::check_bool(Process32FirstW(snapshot.get(), &entry));
    while (entry.th32ProcessID != GetCurrentProcessId()) {
        winrt::check_bool(Process32NextW(snapshot.get(), &entry));
    }
    return winrt::handle(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE,
                                     FALSE, entry.th32ParentProcessID));
}

void rejected(auto verify) {
    try {
        verify();
        assert(false);
    } catch (const char* reason) {
        assert(std::string_view(reason) == "PIPE_REJECTED");
    }
}

void checkPipe(DWORD level) {
    winrt::handle self(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, FALSE, GetCurrentProcessId()));
    auto other = parentProcess();
    assert(GetProcessId(other.get()) && WaitForSingleObject(other.get(), 0) == WAIT_TIMEOUT);

    GUID id{};
    winrt::check_hresult(CoCreateGuid(&id));
    wchar_t suffix[40];
    assert(StringFromGUID2(id, suffix, 40));
    auto name = std::wstring(LR"(\\.\pipe\MailMcp-test-)") + suffix;
    winrt::handle server(CreateNamedPipeW(name.c_str(), PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE,
        PIPE_TYPE_MESSAGE | PIPE_READMODE_MESSAGE | PIPE_REJECT_REMOTE_CLIENTS, 1, 64, 64, 0, nullptr));
    assert(server.get() != INVALID_HANDLE_VALUE);
    winrt::handle client(CreateFileW(name.c_str(), GENERIC_READ | GENERIC_WRITE, 0, nullptr,
                                     OPEN_EXISTING, SECURITY_SQOS_PRESENT | level, nullptr));
    assert(client.get() != INVALID_HANDLE_VALUE);
    assert(ConnectNamedPipe(server.get(), nullptr) || GetLastError() == ERROR_PIPE_CONNECTED);

    rejected([&] { verifyServicePeer(client, other); });
    rejected([&] { verifyServicePeer(server, self); });
    verifyServicePeer(client, self);

    DWORD count{};
    assert(WriteFile(client.get(), "?", 1, &count, nullptr) && count == 1);
    char request{};
    assert(ReadFile(server.get(), &request, 1, &count, nullptr) && count == 1 && request == '?');

    HANDLE raw{};
    assert(OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &raw));
    winrt::handle token(raw);
    const auto sid = tokenUserSid(token.get());
    if (level == SECURITY_ANONYMOUS) {
        rejected([&] { verifyRequestPeer(server, self, sid); });
    } else {
        rejected([&] { verifyRequestPeer(server, other, sid); });
        rejected([&] { verifyRequestPeer(server, self, L"S-1-0-0"); });
        assert(verifyRequestPeer(server, self, sid) == sid);
    }
    assert(!OpenThreadToken(GetCurrentThread(), TOKEN_QUERY, TRUE, &raw) && GetLastError() == ERROR_NO_TOKEN);
}

int main() {
    checkPipe(SECURITY_IDENTIFICATION);
    checkPipe(SECURITY_ANONYMOUS);
}
