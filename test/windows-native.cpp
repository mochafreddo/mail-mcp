#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <wincrypt.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <cassert>
#include <memory>
#include <string_view>
#include "../native/windows/session.h"
#include "../native/windows/vault.h"

int main() {
    winrt::init_apartment();
    Credential item{{L"employee@example.invalid", L"synthetic-한글-\"\n"}, L"null"};
    auto line = packet(item);
    assert(line.find('\n') == std::string::npos);
    auto first = JsonObject::Parse(winrt::to_hstring(line));
    assert(first.Size() == 3 && first.GetNamedValue(L"profile").ValueType() == JsonValueType::Null);
    assert(first.GetNamedString(L"password") == hstring(item.login.password));

    auto reply = JsonObject::Parse(LR"({"username":"employee@example.invalid","uidValidity":"101","startBoundary":null})");
    item.profile = validatedProfile(reply, item.login.username);
    auto repair = JsonObject::Parse(winrt::to_hstring(packet(item)));
    assert(validatedProfile(repair.GetNamedObject(L"profile"), item.login.username) == item.profile);
    try {
        validatedProfile(reply, L"other@example.invalid");
        assert(false);
    } catch (const char* code) {
        assert(std::string_view(code) == "PROFILE_REJECTED");
    }
    reply.SetNamedValue(L"password", JsonValue::CreateStringValue(L"synthetic"));
    try {
        validatedProfile(reply, item.login.username);
        assert(false);
    } catch (const char* code) {
        assert(std::string_view(code) == "PROFILE_REJECTED");
    }
}
