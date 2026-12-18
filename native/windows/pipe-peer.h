#pragma once
#include <windows.h>
#include <sddl.h>
#include <winrt/base.h>
#include <exception>
#include <memory>
#include "session.h"

inline std::wstring tokenUserSid(HANDLE token) {
    alignas(TOKEN_USER) BYTE data[sizeof(TOKEN_USER) + SECURITY_MAX_SID_SIZE];
    DWORD size{};
    winrt::check_bool(GetTokenInformation(token, TokenUser, data, sizeof data, &size));
    LPWSTR sid{};
    winrt::check_bool(ConvertSidToStringSidW(reinterpret_cast<TOKEN_USER*>(data)->User.Sid, &sid));
    std::unique_ptr<wchar_t, decltype(&LocalFree)> storage(sid, LocalFree);
    return sid;
}

inline void verifyServicePeer(const winrt::handle& pipe, const winrt::handle& service) {
    DWORD flags{};
    require(GetNamedPipeInfo(pipe.get(), &flags, nullptr, nullptr, nullptr) &&
            !(flags & PIPE_SERVER_END), "PIPE_REJECTED");
    ULONG server{};
    require(GetNamedPipeServerProcessId(pipe.get(), &server), "PIPE_REJECTED");
    checkPeer(GetProcessId(service.get()), server, WaitForSingleObject(service.get(), 0) == WAIT_TIMEOUT);
}

inline void verifyClientPeer(const winrt::handle& pipe, const winrt::handle& client) {
    ULONG observed{};
    require(GetNamedPipeClientProcessId(pipe.get(), &observed), "PIPE_REJECTED");
    checkPeer(GetProcessId(client.get()), observed, WaitForSingleObject(client.get(), 0) == WAIT_TIMEOUT);
}

inline std::wstring verifyRequestPeer(const winrt::handle& pipe, const winrt::handle& client,
                                      const std::wstring& approvedSid) {
    require(ImpersonateNamedPipeClient(pipe.get()), "PIPE_REJECTED");
    HANDLE raw{};
    const auto opened = OpenThreadToken(GetCurrentThread(), TOKEN_QUERY, TRUE, &raw);
    if (!RevertToSelf()) std::terminate();
    require(opened, "PIPE_REJECTED");
    winrt::handle token(raw);
    auto employeeSid = tokenUserSid(token.get());
    require(employeeSid == approvedSid, "PIPE_REJECTED");

    verifyClientPeer(pipe, client);
    return employeeSid;
}
