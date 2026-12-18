#pragma once
#include <chrono>
#include <format>
#include <sstream>
#include <wincred.h>
#include <winrt/Windows.Data.Json.h>

using namespace winrt::Windows::Data::Json;
using winrt::hstring;
constexpr wchar_t target[] = L"MailMcp/Bizmeka/employee/v1";
constexpr wchar_t owner[] = L"MailMcp dedicated IMAP v1";

std::wstring displayBoundary(const IJsonValue& boundary) {
    require(boundary.ValueType() == JsonValueType::Object, "PROFILE_REJECTED");
    auto fields = boundary.GetObject();
    require(fields.Size() == 3 && fields.HasKey(L"date") && fields.HasKey(L"utc") &&
            fields.HasKey(L"timeZone"), "PROFILE_REJECTED");
    if (fields.GetNamedValue(L"date").ValueType() == JsonValueType::Null) {
        require(fields.GetNamedValue(L"utc").ValueType() == JsonValueType::Null &&
                fields.GetNamedString(L"timeZone") == L"UTC", "PROFILE_REJECTED");
        return L"전체 이력";
    }
    require(fields.GetNamedValue(L"utc").ValueType() == JsonValueType::String &&
            fields.GetNamedValue(L"timeZone").ValueType() == JsonValueType::String &&
            fields.GetNamedValue(L"date").ValueType() == JsonValueType::String, "PROFILE_REJECTED");
    auto date = fields.GetNamedString(L"date");
    auto zone = fields.GetNamedString(L"timeZone");
    auto utc = winrt::to_string(fields.GetNamedString(L"utc"));
    auto name = winrt::to_string(zone);
    require(date.size() == 10 && utc.size() == 24 && !name.empty() && name.size() <= 256 &&
            name.find_first_not_of("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789/_+.-") == std::string::npos,
            "PROFILE_REJECTED");
    try {
        std::chrono::sys_seconds instant;
        std::istringstream input(utc.substr(0, 19));
        input >> std::chrono::parse("%FT%T", instant);
        require(!input.fail() && std::format("{:%FT%T}.000Z", instant) == utc, "PROFILE_REJECTED");
        auto local = std::chrono::locate_zone(name)->to_local(instant);
        require(std::format("{:%FT%T}", local) == winrt::to_string(date) + "T00:00:00", "PROFILE_REJECTED");
    } catch (const std::exception&) {
        throw "PROFILE_REJECTED";
    }
    return std::wstring(date.c_str()) + L" 00:00 (" + zone.c_str() + L")";
}

void checkProfileOwner(const JsonObject& profile, const std::wstring& username) {
    auto generation = profile.GetNamedString(L"uidValidity");
    std::wstring uid(generation.c_str(), generation.size());
    require(profile.Size() == 3 && profile.GetNamedString(L"username") == hstring(username) &&
            !uid.empty() && uid.size() <= 20 && uid.front() != L'0' &&
            uid.find_first_not_of(L"0123456789") == std::wstring::npos, "PROFILE_REJECTED");
    auto boundary = profile.GetNamedValue(L"startBoundary");
    require(boundary.ValueType() == JsonValueType::Object || boundary.ValueType() == JsonValueType::Null,
            "PROFILE_REJECTED");
}

std::wstring validatedProfile(const JsonObject& profile, const std::wstring& username) {
    checkProfileOwner(profile, username);
    displayBoundary(profile.GetNamedValue(L"startBoundary"));
    return std::wstring(profile.Stringify().c_str());
}

std::string packet(const Credential& value) {
    JsonObject json;
    json.SetNamedValue(L"username", JsonValue::CreateStringValue(value.login.username));
    json.SetNamedValue(L"password", JsonValue::CreateStringValue(value.login.password));
    json.SetNamedValue(L"profile", JsonValue::Parse(value.profile));
    return winrt::to_string(json.Stringify());
}

struct ProtectedBytes {
    DATA_BLOB blob{};
    ~ProtectedBytes() {
        if (blob.pbData) {
            SecureZeroMemory(blob.pbData, blob.cbData);
            LocalFree(blob.pbData);
        }
    }
};

std::optional<Credential> readLegacyForRemoval() {
    PCREDENTIALW raw = nullptr;
    if (!CredReadW(target, CRED_TYPE_GENERIC, 0, &raw)) {
        if (GetLastError() == ERROR_NOT_FOUND) return std::nullopt;
        throw "CREDENTIAL_DENIED";
    }
    std::unique_ptr<CREDENTIALW, decltype(&CredFree)> guard(raw, CredFree);
    require(raw->Comment && std::wstring_view(raw->Comment) == owner &&
            raw->UserName && raw->Persist == CRED_PERSIST_LOCAL_MACHINE, "CREDENTIAL_REJECTED");
    DATA_BLOB encrypted{raw->CredentialBlobSize, raw->CredentialBlob};
    ProtectedBytes bytes;
    LPWSTR description = nullptr;
    require(CryptUnprotectData(&encrypted, &description, nullptr, nullptr, nullptr,
                               CRYPTPROTECT_UI_FORBIDDEN, &bytes.blob), "CREDENTIAL_REJECTED");
    const bool ours = description && std::wstring_view(description) == target;
    LocalFree(description);
    require(ours, "CREDENTIAL_REJECTED");
    auto data = std::string_view(reinterpret_cast<char*>(bytes.blob.pbData), bytes.blob.cbData);
    auto json = JsonObject::Parse(winrt::to_hstring(data));
    auto username = json.GetNamedString(L"username");
    auto password = json.GetNamedString(L"password");
    require(json.Size() == 3 && username == hstring(raw->UserName) && !username.empty() &&
            !password.empty(), "CREDENTIAL_REJECTED");
    Login login{std::wstring(username.c_str(), username.size()), {}};
    checkProfileOwner(json.GetNamedObject(L"profile"), login.username);
    return Credential{std::move(login), L"null"};
}

void writeCredential(const Credential& value) {
    auto data = packet(value);
    DATA_BLOB plain{static_cast<DWORD>(data.size()), reinterpret_cast<BYTE*>(data.data())};
    ProtectedBytes encrypted;
    auto ok = CryptProtectData(&plain, target, nullptr, nullptr, nullptr,
                               CRYPTPROTECT_UI_FORBIDDEN, &encrypted.blob);
    SecureZeroMemory(data.data(), data.size());
    require(ok && encrypted.blob.cbData <= CRED_MAX_CREDENTIAL_BLOB_SIZE, "CREDENTIAL_REJECTED");
    CREDENTIALW entry{};
    entry.Type = CRED_TYPE_GENERIC;
    entry.TargetName = const_cast<wchar_t*>(target);
    entry.Comment = const_cast<wchar_t*>(owner);
    entry.Persist = CRED_PERSIST_LOCAL_MACHINE;
    entry.UserName = const_cast<wchar_t*>(value.login.username.c_str());
    entry.CredentialBlobSize = encrypted.blob.cbData;
    entry.CredentialBlob = encrypted.blob.pbData;
    require(CredWriteW(&entry, 0), "CREDENTIAL_WRITE_FAILED");
}

Login promptLogin() {
    CREDUI_INFOW ui{};
    ui.cbSize = sizeof ui;
    ui.pszCaptionText = L"Mail MCP";
    ui.pszMessageText = L"비즈메카 EZ 전체 메일 주소와 POP3/IMAP 전용 비밀번호를 입력하세요.";
    wchar_t name[CREDUI_MAX_USERNAME_LENGTH + 1]{};
    wchar_t password[CREDUI_MAX_PASSWORD_LENGTH + 1]{};
    BOOL save = FALSE;
    auto code = CredUIPromptForCredentialsW(&ui, target, nullptr, 0, name, static_cast<ULONG>(std::size(name)),
        password, static_cast<ULONG>(std::size(password)), &save,
        CREDUI_FLAGS_GENERIC_CREDENTIALS | CREDUI_FLAGS_ALWAYS_SHOW_UI | CREDUI_FLAGS_DO_NOT_PERSIST);
    Login login{name, password};
    SecureZeroMemory(password, sizeof password);
    if (code == ERROR_CANCELLED) throw "USER_CANCELLED";
    require(code == NO_ERROR && !login.password.empty() &&
            login.username.find_first_of(L" \r\n\t\\") == std::wstring::npos &&
            login.username.find(L'@') != std::wstring::npos, "INPUT_REJECTED");
    return login;
}
