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
    auto all = JsonObject::Parse(LR"({"date":null,"timeZone":"UTC","utc":null})");
    assert(displayBoundary(all) == L"전체 이력");
    auto dated = JsonObject::Parse(LR"({"date":"2026-01-01","timeZone":"Asia/Seoul","utc":"2025-12-31T15:00:00.000Z"})");
    assert(displayBoundary(dated) == L"2026-01-01 00:00 (Asia/Seoul)");
    for (auto invalid : {L"null", LR"({"date":null,"timeZone":"UTC"})",
                         LR"({"date":null,"timeZone":"UTC","utc":null,"extra":1})",
                         LR"({"date":"2026-01-01","timeZone":"Asia/Seoul","utc":"2025-12-31T15:01:00.000Z"})",
                         LR"({"date":"2026-01-01","timeZone":"Asia/Seoul","utc":"2025-12-31T15:00:00.001Z"})",
                         LR"({"date":"2026-01-01","timeZone":"Asia/Seoul","utc":"2025-12-31T15:00:00Z"})",
                         LR"({"date":"2026-01-02","timeZone":"Asia/Seoul","utc":"2025-12-31T15:00:00.000Z"})",
                         LR"({"date":"2026-01-01","timeZone":"Invalid/Zone","utc":"2026-01-01T00:00:00.000Z"})",
                         LR"({"date":null,"timeZone":"Asia/Seoul","utc":null})",
                         LR"({"date":"2026-01-01","timeZone":"Asia/Seoul","utc":null})"}) {
        try {
            displayBoundary(JsonValue::Parse(invalid));
            assert(false);
        } catch (const char* code) {
            assert(std::string_view(code) == "PROFILE_REJECTED");
        }
    }
    Credential item{{L"employee@example.invalid", L"synthetic-한글-\"\n"}, L"null"};
    auto line = packet(item);
    assert(line.find('\n') == std::string::npos);
    auto first = JsonObject::Parse(winrt::to_hstring(line));
    assert(first.Size() == 3 && first.GetNamedValue(L"profile").ValueType() == JsonValueType::Null);
    assert(first.GetNamedString(L"password") == hstring(item.login.password));

    auto reply = JsonObject::Parse(LR"({"username":"employee@example.invalid","uidValidity":"101","startBoundary":null})");
    for (auto boundary : {L"null", LR"({"date":"2026-01-01","timeZone":"Invalid/Zone","utc":"2026-01-01T00:00:00.000Z"})"}) {
        reply.SetNamedValue(L"startBoundary", JsonValue::Parse(boundary));
        checkProfileOwner(reply, item.login.username);
        try {
            validatedProfile(reply, item.login.username);
            assert(false);
        } catch (const char* code) {
            assert(std::string_view(code) == "PROFILE_REJECTED");
        }
    }
    reply.SetNamedValue(L"startBoundary", dated);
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
