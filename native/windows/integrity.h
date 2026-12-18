#pragma once
#include <wintrust.h>
#include <softpub.h>
#include <shlobj.h>
#include <bcrypt.h>
#include <array>
#include <filesystem>
#include <fstream>
#include <map>
#include <release.h>

namespace fs = std::filesystem;

class Sha256 {
    BCRYPT_HASH_HANDLE hash{};
public:
    Sha256() {
        require(BCryptCreateHash(BCRYPT_SHA256_ALG_HANDLE, &hash, nullptr, 0, nullptr, 0, 0) == 0, "HASH_FAILED");
    }
    ~Sha256() { BCryptDestroyHash(hash); }
    void update(BYTE* bytes, DWORD size) {
        require(BCryptHashData(hash, bytes, size, 0) == 0, "HASH_FAILED");
    }
    std::string finish() {
        BYTE bytes[32];
        require(BCryptFinishHash(hash, bytes, sizeof bytes, 0) == 0, "HASH_FAILED");
        std::string result;
        constexpr char hex[] = "0123456789abcdef";
        for (auto b : bytes) {
            result += hex[b >> 4];
            result += hex[b & 15];
        }
        return result;
    }
};

void verifyPublisher(const fs::path& exe) {
    WINTRUST_FILE_INFO file{};
    file.cbStruct = sizeof file;
    file.pcwszFilePath = exe.c_str();
    WINTRUST_DATA trust{};
    trust.cbStruct = sizeof trust;
    trust.dwUIChoice = WTD_UI_NONE;
    trust.fdwRevocationChecks = WTD_REVOKE_WHOLECHAIN;
    trust.dwUnionChoice = WTD_CHOICE_FILE;
    trust.pFile = &file;
    trust.dwStateAction = WTD_STATEACTION_VERIFY;
    GUID policy = WINTRUST_ACTION_GENERIC_VERIFY_V2;
    const auto status = WinVerifyTrust(nullptr, &policy, &trust);
    bool pinned = false;
    if (status == ERROR_SUCCESS && trust.hWVTStateData) {
        auto data = WTHelperProvDataFromStateData(trust.hWVTStateData);
        auto signer = data ? WTHelperGetProvSignerFromChain(data, 0, FALSE, 0) : nullptr;
        if (signer && signer->csCertChain && signer->pasCertChain[0].pCert) {
            auto cert = signer->pasCertChain[0].pCert;
            Sha256 digest;
            digest.update(cert->pbCertEncoded, cert->cbCertEncoded);
            pinned = digest.finish() == publisher;
        }
    }
    trust.dwStateAction = WTD_STATEACTION_CLOSE;
    WinVerifyTrust(nullptr, &policy, &trust);
    require(pinned, "PUBLISHER_REJECTED");
}

fs::path verifyRelease(bool stage) {
    wchar_t path[32768];
    auto size = GetModuleFileNameW(nullptr, path, static_cast<DWORD>(std::size(path)));
    require(size && size < std::size(path), "PATH_REJECTED");
    const fs::path exe(path);
    const auto root = exe.parent_path();
    require(exe.filename() == L"MailMcp.exe" && root.filename() == version, "PATH_REJECTED");
    if (!stage) {
        PWSTR folder = nullptr;
        winrt::check_hresult(SHGetKnownFolderPath(FOLDERID_ProgramFilesX64, KF_FLAG_DEFAULT_PATH, nullptr, &folder));
        fs::path approved = fs::path(folder) / L"MailMcp" / version;
        CoTaskMemFree(folder);
        require(root == approved, "PATH_REJECTED");
    }
    for (auto dir = root; dir != dir.root_path(); dir = dir.parent_path())
        require(!(GetFileAttributesW(dir.c_str()) & FILE_ATTRIBUTE_REPARSE_POINT), "PATH_REJECTED");
    verifyPublisher(exe);

    std::map<std::wstring, std::string> expected;
    for (const auto& item : payload) expected.emplace(item.path, item.hash);
    std::array<BYTE,65536> buffer;
    for (const auto& item : fs::recursive_directory_iterator(root)) {
        const auto& file = item.path();
        require(!(GetFileAttributesW(file.c_str()) & FILE_ATTRIBUTE_REPARSE_POINT), "PATH_REJECTED");
        if (item.is_directory() || file == exe) continue;
        auto entry = expected.find(file.lexically_relative(root).generic_wstring());
        require(entry != expected.end() && item.is_regular_file(), "PAYLOAD_REJECTED");
        std::ifstream input(file, std::ios::binary);
        Sha256 digest;
        while (input) {
            input.read(reinterpret_cast<char*>(buffer.data()), buffer.size());
            digest.update(buffer.data(), static_cast<DWORD>(input.gcount()));
        }
        require(input.eof() && !input.bad() && digest.finish() == entry->second, "PAYLOAD_REJECTED");
        expected.erase(entry);
    }
    require(expected.empty(), "PAYLOAD_REJECTED");
    return root;
}
