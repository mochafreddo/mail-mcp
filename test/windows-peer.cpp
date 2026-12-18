#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#define _WIN32_WINNT 0x0A00
#include "../native/windows/pipe-peer.h"
#include <objbase.h>
#include <cassert>
#include <string_view>

winrt::handle process(DWORD pid) {
    winrt::handle handle(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, FALSE, pid));
    assert(GetProcessId(handle.get()) == pid && WaitForSingleObject(handle.get(), 0) == WAIT_TIMEOUT);
    return handle;
}

void rejected(auto verify) {
    try {
        verify();
        assert(false);
    } catch (const char* reason) {
        assert(std::string_view(reason) == "PIPE_REJECTED");
    }
}

std::wstring pipeName(const std::wstring& suffix) {
    return std::wstring(LR"(\\.\pipe\MailMcp-test-)") + suffix;
}

void sendRequest(const std::wstring& suffix, DWORD parent, DWORD level) {
    auto name = pipeName(suffix);
    winrt::handle ready(OpenEventW(EVENT_MODIFY_STATE, FALSE, suffix.c_str()));
    auto service = process(parent);
    auto self = process(GetCurrentProcessId());
    winrt::handle client(CreateFileW(name.c_str(), GENERIC_READ | GENERIC_WRITE, 0, nullptr,
                                     OPEN_EXISTING, SECURITY_SQOS_PRESENT | level, nullptr));
    assert(client.get() != INVALID_HANDLE_VALUE);
    rejected([&] { verifyServicePeer(client, self); });
    verifyServicePeer(client, service);
    DWORD count{};
    assert(WriteFile(client.get(), "?", 1, &count, nullptr) && count == 1);
    assert(SetEvent(ready.get()));
    char reply{};
    assert(ReadFile(client.get(), &reply, 1, &count, nullptr) && count == 1 && reply == '!');
}

void checkPipe(DWORD level) {
    auto self = process(GetCurrentProcessId());
    GUID id{};
    winrt::check_hresult(CoCreateGuid(&id));
    wchar_t suffix[40];
    assert(StringFromGUID2(id, suffix, 40));
    auto name = pipeName(suffix);
    winrt::handle ready(CreateEventW(nullptr, TRUE, FALSE, suffix));
    assert(ready && GetLastError() != ERROR_ALREADY_EXISTS);
    winrt::handle server(CreateNamedPipeW(name.c_str(), PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE,
        PIPE_TYPE_MESSAGE | PIPE_READMODE_MESSAGE | PIPE_REJECT_REMOTE_CLIENTS, 1, 64, 64, 0, nullptr));
    assert(server.get() != INVALID_HANDLE_VALUE);
    wchar_t exe[32768];
    auto length = GetModuleFileNameW(nullptr, exe, 32768);
    assert(length && length < 32768);
    auto args = L"\"" + std::wstring(exe) + L"\" " + suffix + L" " +
                std::to_wstring(GetCurrentProcessId()) + L" " + std::to_wstring(level);
    STARTUPINFOW startup{};
    startup.cb = sizeof startup;
    PROCESS_INFORMATION info{};
    assert(CreateProcessW(exe, args.data(), nullptr, nullptr, FALSE, 0, nullptr, nullptr, &startup, &info));
    winrt::handle child(info.hProcess), thread(info.hThread);
    HANDLE waits[]{ready.get(), child.get()};
    assert(WaitForMultipleObjects(2, waits, FALSE, 10000) == WAIT_OBJECT_0);
    assert(ConnectNamedPipe(server.get(), nullptr) || GetLastError() == ERROR_PIPE_CONNECTED);
    rejected([&] { verifyServicePeer(server, self); });
    DWORD count{};
    char request{};
    assert(ReadFile(server.get(), &request, 1, &count, nullptr));
    assert(count == 1 && request == '?');

    HANDLE raw{};
    assert(OpenProcessToken(child.get(), TOKEN_QUERY, &raw));
    winrt::handle token(raw);
    DWORD bytes{};
    GetTokenInformation(token.get(), TokenUser, nullptr, 0, &bytes);
    std::vector<BYTE> buffer(bytes);
    assert(GetTokenInformation(token.get(), TokenUser, buffer.data(), bytes, &bytes));
    LPWSTR sid{};
    assert(ConvertSidToStringSidW(reinterpret_cast<TOKEN_USER*>(buffer.data())->User.Sid, &sid));
    if (level == SECURITY_ANONYMOUS) {
        rejected([&] { verifyRequestPeer(server, child, sid); });
    } else {
        rejected([&] { verifyRequestPeer(server, self, sid); });
        rejected([&] { verifyRequestPeer(server, child, L"S-1-0-0"); });
        assert(verifyRequestPeer(server, child, sid) == sid);
    }
    LocalFree(sid);
    assert(!OpenThreadToken(GetCurrentThread(), TOKEN_QUERY, TRUE, &raw) && GetLastError() == ERROR_NO_TOKEN);
    assert(WriteFile(server.get(), "!", 1, &count, nullptr) && count == 1);
    assert(WaitForSingleObject(child.get(), 10000) == WAIT_OBJECT_0);
    DWORD status{};
    assert(GetExitCodeProcess(child.get(), &status) && status == 0);
}

int wmain(int argc, wchar_t** argv) {
    if (argc == 4) {
        sendRequest(argv[1], std::stoul(argv[2]), std::stoul(argv[3]));
        return 0;
    }
    assert(argc == 1);
    checkPipe(SECURITY_IDENTIFICATION);
    checkPipe(SECURITY_ANONYMOUS);
    return 0;
}
