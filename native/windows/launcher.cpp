#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#define _WIN32_WINNT 0x0A00
#include <windows.h>
#include <wincrypt.h>
#include <sddl.h>
#include <winrt/base.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <cstdio>
#include <memory>
#include <string_view>
#include "session.h"
#include "integrity.h"
#include "vault.h"

std::wstring userSid() {
    HANDLE raw{};
    winrt::check_bool(OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &raw));
    winrt::handle token(raw);
    DWORD size{};
    GetTokenInformation(raw, TokenUser, nullptr, 0, &size);
    std::vector<BYTE> data(size);
    winrt::check_bool(GetTokenInformation(raw, TokenUser, data.data(), size, &size));
    LPWSTR sid{};
    winrt::check_bool(ConvertSidToStringSidW(reinterpret_cast<TOKEN_USER*>(data.data())->User.Sid, &sid));
    std::wstring result(sid);
    LocalFree(sid);
    return result;
}

winrt::handle privatePipe(const std::wstring& name) {
    auto acl = L"D:P(A;;GA;;;" + userSid() + L")";
    SECURITY_ATTRIBUTES security{sizeof(SECURITY_ATTRIBUTES), nullptr, FALSE};
    winrt::check_bool(ConvertStringSecurityDescriptorToSecurityDescriptorW(
        acl.c_str(), SDDL_REVISION_1, &security.lpSecurityDescriptor, nullptr));
    auto raw = CreateNamedPipeW(name.c_str(), PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE,
        PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_NOWAIT | PIPE_REJECT_REMOTE_CLIENTS,
        1, 16384, 16384, 0, &security);
    LocalFree(security.lpSecurityDescriptor);
    require(raw != INVALID_HANDLE_VALUE, "PIPE_FAILED");
    return winrt::handle(raw);
}

winrt::handle startNode(const fs::path& root, const Command& cmd, const std::wstring& pipe) {
    auto node = (root / L"node.exe").wstring();
    auto script = (root / L"app/src/employee.js").wstring();
    auto command = L"\"" + node + L"\" --no-global-search-paths --permission --allow-net \"--allow-fs-read="
        + root.wstring() + L"\\*\" \"" + script + L"\"";
    if (cmd.mode == Mode::setup) command += L" --setup " + cmd.scope;
    if (cmd.mode == Mode::repair) command += L" --repair";
    wchar_t system[MAX_PATH];
    auto length = GetWindowsDirectoryW(system, MAX_PATH);
    require(length && length < MAX_PATH, "PATH_REJECTED");
    std::wstring env = L"MAIL_MCP_PIPE=" + pipe;
    env += L'\0';
    env += L"SystemRoot=";
    env += system;
    env += L'\0';
    STARTUPINFOW startup{};
    startup.cb = sizeof startup;
    startup.dwFlags = STARTF_USESTDHANDLES;
    startup.hStdInput = GetStdHandle(STD_INPUT_HANDLE);
    startup.hStdOutput = GetStdHandle(STD_OUTPUT_HANDLE);
    startup.hStdError = GetStdHandle(STD_ERROR_HANDLE);
    PROCESS_INFORMATION process{};
    require(CreateProcessW(node.c_str(), command.data(), nullptr, nullptr, TRUE, CREATE_UNICODE_ENVIRONMENT,
            env.data(), root.c_str(), &startup, &process), "START_FAILED");
    CloseHandle(process.hThread);
    return winrt::handle(process.hProcess);
}

std::wstring exchangeWithNode(const fs::path& root, const Command& cmd, const Credential& item) {
    GUID id{};
    winrt::check_hresult(CoCreateGuid(&id));
    wchar_t suffix[40];
    require(StringFromGUID2(id, suffix, 40), "PIPE_FAILED");
    std::wstring name = LR"(\\.\pipe\MailMcp-)";
    name += suffix;
    auto pipe = privatePipe(name);
    auto process = startNode(root, cmd, name);
    const auto deadline = GetTickCount64() + 90000;
    try {
        for (;;) {
            if (ConnectNamedPipe(pipe.get(), nullptr)) continue;
            auto error = GetLastError();
            if (error == ERROR_PIPE_CONNECTED) break;
            require(error == ERROR_PIPE_LISTENING && GetTickCount64() < deadline &&
                    WaitForSingleObject(process.get(), 10) == WAIT_TIMEOUT, "PIPE_FAILED");
        }
        ULONG client{};
        require(GetNamedPipeClientProcessId(pipe.get(), &client), "PIPE_REJECTED");
        checkClient(GetProcessId(process.get()), client, WaitForSingleObject(process.get(), 0) == WAIT_TIMEOUT);
        auto line = packet(item);
        line += '\n';
        DWORD sent{};
        auto ok = WriteFile(pipe.get(), line.data(), static_cast<DWORD>(line.size()), &sent, nullptr);
        SecureZeroMemory(line.data(), line.size());
        require(ok && sent == line.size(), "PIPE_FAILED");

        std::wstring result;
        if (cmd.mode == Mode::server) {
            require(FlushFileBuffers(pipe.get()), "PIPE_FAILED");
        } else {
            std::string reply;
            while (reply.find('\n') == std::string::npos) {
                char buffer[4096];
                DWORD count{};
                require(GetTickCount64() < deadline && reply.size() < sizeof buffer, "DISCOVERY_FAILED");
                if (ReadFile(pipe.get(), buffer, sizeof buffer, &count, nullptr) && count) {
                    reply.append(buffer, count);
                } else {
                    require(GetLastError() == ERROR_NO_DATA, "DISCOVERY_FAILED");
                    Sleep(10);
                }
            }
            require(reply.size() <= 4096 && reply.find('\n') == reply.size()-1, "PROFILE_REJECTED");
            auto profile = JsonObject::Parse(winrt::to_hstring(reply));
            result = validatedProfile(profile, item.login.username);
        }
        pipe.close();
        auto timeout = cmd.mode == Mode::server ? INFINITE : 10000UL;
        require(WaitForSingleObject(process.get(), timeout) == WAIT_OBJECT_0, "CHILD_TIMEOUT");
        DWORD status{};
        require(GetExitCodeProcess(process.get(), &status) && !status, "CHILD_FAILED");
        if (cmd.mode == Mode::setup) {
            auto boundary = JsonObject::Parse(result).GetNamedValue(L"startBoundary");
            std::wstring start = L"전체 기간";
            if (boundary.ValueType() == JsonValueType::Object) {
                auto fields = boundary.GetObject();
                if (fields.HasKey(L"date") && fields.GetNamedValue(L"date").ValueType() == JsonValueType::String) {
                    start = fields.GetNamedString(L"date").c_str();
                    start += L" ";
                    start += fields.GetNamedString(L"timeZone").c_str();
                } else {
                    start = boundary.Stringify().c_str();
                }
            }
            auto preview = L"이 계정과 조회 기간을 저장할까요?\n" + item.login.username + L"\n" + start;
            require(MessageBoxW(nullptr, preview.c_str(), L"Mail MCP", MB_YESNO | MB_DEFBUTTON2) == IDYES, "CANCELLED");
        }
        return result;
    } catch (...) {
        TerminateProcess(process.get(), 1);
        throw;
    }
}

struct Launcher {
    fs::path root;
    winrt::handle lock;
    void verify() {
        for (auto key : {L"NODE_OPTIONS", L"NODE_PATH", L"NODE_EXTRA_CA_CERTS",
                         L"MAIL_MCP_CONFIG", L"MAIL_MCP_PIPE"}) {
            require(!GetEnvironmentVariableW(key, nullptr, 0), "ENVIRONMENT_REJECTED");
        }
        root = verifyRelease(false);
    }
    void lockChanges() {
        auto name = L"Global\\MailMcp-employee-" + userSid();
        lock.attach(CreateMutexW(nullptr, TRUE, name.c_str()));
        require(lock && GetLastError() != ERROR_ALREADY_EXISTS, "SETUP_BUSY");
    }
    auto read() { return readCredential(); }
    auto prompt() { return promptLogin(); }
    auto exchange(const Command& cmd, const Credential& item) { return exchangeWithNode(root, cmd, item); }
    void write(const Credential& value) { writeCredential(value); }
    bool confirmRemoval(const std::wstring& name) {
        auto question = L"다음 계정의 Mail MCP 전용 비밀번호와 조회 설정을 삭제할까요?\n" + name + L"\n" + target;
        return MessageBoxW(nullptr, question.c_str(), L"Mail MCP", MB_YESNO | MB_DEFBUTTON2) == IDYES;
    }
    void remove() { require(CredDeleteW(target, CRED_TYPE_GENERIC, 0), "REMOVE_FAILED"); }
};

int wmain(int argc, wchar_t** argv) {
    try {
        winrt::check_bool(SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32));
        winrt::init_apartment();
        if (argc == 2 && std::wstring_view(argv[1]) == L"--verify") {
            verifyRelease(true);
            return 0;
        }
        auto cmd = parse(std::vector<std::wstring>(argv + 1, argv + argc));
        Launcher launcher;
        run(launcher, cmd);
        return 0;
    } catch (const char* code) {
        std::fprintf(stderr, "%s\n", code);
    } catch (...) {
        std::fputs("LAUNCHER_REJECTED\n", stderr);
    }
    return 1;
}
