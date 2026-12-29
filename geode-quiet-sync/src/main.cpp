#include <Geode/Geode.hpp>
#include <Geode/binding/PlayLayer.hpp>
#include <Geode/modify/MenuLayer.hpp>
#include <Geode/utils/async.hpp>
#include <Geode/utils/web.hpp>
#include <Geode/loader/SettingV3.hpp>
#include <Geode/binding/ButtonSprite.hpp>
#include <Geode/binding/CCMenuItemSpriteExtra.hpp>

#include <algorithm>
#include <chrono>
#include <string>
#include <utility>
#include <vector>

using namespace geode::prelude;

namespace {
constexpr char kArchiveApi[] =
    "https://ripiqfcdurmdwgawgbva.supabase.co/functions/v1/archive-api";
constexpr char kBoomlingsDownload[] =
    "https://www.boomlings.com/database/downloadGJLevel22.php";
constexpr char kBoomlingsCatalogue[] =
    "https://www.boomlings.com/database/getGJLevels21.php";
constexpr char kCommonSecret[] = "Wmfd2893gb7";
constexpr auto kDownloadInterval = std::chrono::seconds(5);
constexpr auto kIdlePollInterval = std::chrono::seconds(30);

using Clock = std::chrono::steady_clock;

std::vector<std::string> split(std::string const& input, char delimiter) {
    std::vector<std::string> output;
    std::string current;
    for (char ch : input) {
        if (ch == delimiter) {
            output.push_back(std::move(current));
            current.clear();
        }
        else {
            current.push_back(ch);
        }
    }
    output.push_back(std::move(current));
    return output;
}

std::string trim(std::string value) {
    auto isSpace = [](unsigned char ch) {
        return ch == ' ' || ch == '\n' || ch == '\r' || ch == '\t';
    };
    while (!value.empty() && isSpace(static_cast<unsigned char>(value.front()))) {
        value.erase(value.begin());
    }
    while (!value.empty() && isSpace(static_cast<unsigned char>(value.back()))) {
        value.pop_back();
    }
    return value;
}

std::string valueForKey(std::string const& record, std::string const& wantedKey) {
    auto fields = split(record, ':');
    for (size_t i = 0; i + 1 < fields.size(); i += 2) {
        if (fields[i] == wantedKey) {
            return fields[i + 1];
        }
    }
    return {};
}

bool isNumericId(std::string const& value) {
    if (value.empty() || value.size() > 12) {
        return false;
    }
    return std::all_of(value.begin(), value.end(), [](unsigned char ch) {
        return ch >= '0' && ch <= '9';
    });
}

bool isHex(std::string const& value, size_t expectedLength) {
    if (value.size() != expectedLength) {
        return false;
    }
    return std::all_of(value.begin(), value.end(), [](unsigned char ch) {
        return (ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f') ||
               (ch >= 'A' && ch <= 'F');
    });
}

bool parseBoomlingsLevel(
    std::string const& response,
    std::string const& requestedId,
    std::string& encodedLevel,
    std::string& hash1
) {
    auto firstHash = response.find('#');
    if (firstHash == std::string::npos) {
        return false;
    }

    auto levelRecord = response.substr(0, firstHash);
    if (valueForKey(levelRecord, "1") != requestedId) {
        return false;
    }

    encodedLevel = valueForKey(levelRecord, "4");
    auto secondHash = response.find('#', firstHash + 1);
    hash1 = response.substr(
        firstHash + 1,
        secondHash == std::string::npos
            ? std::string::npos
            : secondHash - firstHash - 1
    );

    return encodedLevel.size() >= 10 &&
           encodedLevel.size() <= 16'000'000 &&
           isHex(hash1, 40);
}

bool catalogueContainsId(std::string const& response, std::string const& requestedId) {
    auto firstHash = response.find('#');
    if (firstHash == std::string::npos || response.find('|') == std::string::npos) {
        return false;
    }

    auto records = split(response.substr(0, firstHash), '|');
    for (auto const& record : records) {
        if (valueForKey(record, "1") == requestedId) {
            return true;
        }
    }
    return false;
}

class QuietSync {
public:
    static QuietSync& get() {
        static QuietSync instance;
        return instance;
    }

    void onMenuEnter() {
        m_menuActive = true;
        m_sessionBlocked = false;
        m_nextAction = Clock::now() + std::chrono::seconds(3);
    }

    void onMenuExit() {
        // Release an unused lease in a detached request. If an import is already
        // in flight, let it finish or expire rather than racing the import.
        if (!m_importing && !m_claimId.empty() && !m_claimToken.empty()) {
            auto payload = matjson::Value::object();
            payload["claimId"] = m_claimId;
            payload["claimToken"] = m_claimToken;
            payload["outcome"] = "defer";
            payload["detail"] = "Main menu closed before this claim was imported.";

            geode::async::spawn(
                web::WebRequest()
                    .header("Content-Type", "application/json")
                    .bodyJSON(payload)
                    .post(std::string(kArchiveApi) + "/levels/mod/release"),
                [](web::WebResponse) {}
            );
        }

        m_request.cancel();
        m_menuActive = false;
        m_busy = false;
        m_waitingLookup = false;
        m_importing = false;
        clearClaim();
    }

    void tick() {
        if (!m_menuActive || !enabled() || m_sessionBlocked || m_busy) {
            return;
        }
        if (PlayLayer::get()) {
            return;
        }
        if (Clock::now() < m_nextAction) {
            return;
        }

        if (m_waitingLookup) {
            requestMetadataLookup();
        }
        else {
            requestClaim();
        }
    }

private:
    async::TaskHolder<web::WebResponse> m_request;
    bool m_menuActive = false;
    bool m_busy = false;
    bool m_waitingLookup = false;
    bool m_importing = false;
    bool m_sessionBlocked = false;
    Clock::time_point m_nextAction = Clock::now();

    std::string m_claimId;
    std::string m_claimToken;
    std::string m_levelId;
    std::string m_encodedLevel;
    std::string m_hash1;

    bool enabled() const {
        return Mod::get()->getSettingValue<bool>("enable-sync");
    }

    void clearClaim() {
        m_claimId.clear();
        m_claimToken.clear();
        m_levelId.clear();
        m_encodedLevel.clear();
        m_hash1.clear();
    }

    void setNextAction(std::chrono::seconds delay) {
        m_nextAction = Clock::now() + delay;
    }

    void requestClaim() {
        m_busy = true;

        auto payload = matjson::Value::object();
        payload["clientVersion"] = "0.3.0";

        m_request.spawn(
            "GDLA Quiet Sync: claim missing level",
            web::WebRequest()
                .header("Content-Type", "application/json")
                .bodyJSON(payload)
                .post(std::string(kArchiveApi) + "/levels/mod/claim"),
            [this](web::WebResponse response) {
                if (!m_menuActive) {
                    return;
                }
                if (!response.ok()) {
                    m_busy = false;
                    setNextAction(response.code() == 429
                        ? std::chrono::seconds(60)
                        : std::chrono::seconds(30));
                    if (response.code() == 403) {
                        m_sessionBlocked = true;
                    }
                    log::warn("GDLA Quiet Sync claim request failed: HTTP {}", response.code());
                    return;
                }

                auto parsed = response.json();
                if (!parsed) {
                    m_busy = false;
                    m_sessionBlocked = true;
                    log::warn("GDLA Quiet Sync received invalid JSON from the claim endpoint.");
                    return;
                }

                auto json = parsed.unwrap();
                if (!json["ok"].asBool().unwrapOr(false)) {
                    m_busy = false;
                    setNextAction(std::chrono::seconds(60));
                    log::warn("GDLA Quiet Sync claim endpoint returned an error.");
                    return;
                }

                if (!json["available"].asBool().unwrapOr(false)) {
                    m_busy = false;
                    setNextAction(kIdlePollInterval);
                    return;
                }

                m_claimId = json["claimId"].asString().unwrapOr("");
                m_claimToken = json["claimToken"].asString().unwrapOr("");
                m_levelId = json["levelId"].asString().unwrapOr("");

                if (m_claimId.empty() || !isHex(m_claimToken, 64) || !isNumericId(m_levelId)) {
                    m_busy = false;
                    m_sessionBlocked = true;
                    log::warn("GDLA Quiet Sync received an invalid claim response; stopping this session.");
                    return;
                }

                if (!enabled()) {
                    releaseClaim("defer", "Sync was disabled before the download started.", false, std::chrono::seconds(0));
                    return;
                }
                requestPlayableLevel();
            }
        );
    }

    void requestPlayableLevel() {
        if (!m_menuActive || !enabled()) {
            releaseClaim("defer", "Sync was disabled before the download started.", false, std::chrono::seconds(0));
            return;
        }

        // This request profile is intentionally Windows / Geometry Dash 2.2091-only in mod.json.
        // Boomlings documents binaryVersion=51 for 2.209/2.2091 and dvs=3 for Windows.
        std::string body =
            "levelID=" + m_levelId +
            "&secret=" + kCommonSecret +
            "&gameVersion=22&binaryVersion=51&dvs=3";

        m_request.spawn(
            "GDLA Quiet Sync: official Geometry Dash download",
            web::WebRequest()
                .userAgent("")
                .header("Content-Type", "application/x-www-form-urlencoded")
                .bodyString(body)
                .post(kBoomlingsDownload),
            [this](web::WebResponse response) {
                if (!m_menuActive) {
                    return;
                }
                if (response.code() == 403 || response.code() == 429) {
                    releaseClaim(
                        "defer",
                        "Boomlings refused or rate-limited the download request.",
                        true,
                        std::chrono::seconds(0)
                    );
                    return;
                }
                if (!response.ok()) {
                    releaseClaim(
                        "defer",
                        "Boomlings download request failed with HTTP " + std::to_string(response.code()) + ".",
                        false,
                        std::chrono::seconds(60)
                    );
                    return;
                }

                auto textResult = response.string();
                if (!textResult) {
                    releaseClaim("defer", "Boomlings response could not be read.", true, std::chrono::seconds(0));
                    return;
                }
                auto responseText = trim(textResult.unwrap());

                if (responseText == "-1") {
                    m_busy = false;
                    m_waitingLookup = true;
                    setNextAction(kDownloadInterval);
                    return;
                }

                if (!parseBoomlingsLevel(responseText, m_levelId, m_encodedLevel, m_hash1)) {
                    releaseClaim(
                        "defer",
                        "Boomlings response did not contain the claimed ID and a valid level payload/hash field.",
                        true,
                        std::chrono::seconds(0)
                    );
                    return;
                }

                if (!enabled()) {
                    releaseClaim("defer", "Sync was disabled before the level import.", false, std::chrono::seconds(0));
                    return;
                }
                importPlayableLevel();
            }
        );
    }

    void requestMetadataLookup() {
        if (!m_menuActive || !enabled()) {
            releaseClaim("defer", "Sync was disabled before the metadata check.", false, std::chrono::seconds(0));
            return;
        }

        m_waitingLookup = false;
        m_busy = true;

        std::string body =
            "secret=" + std::string(kCommonSecret) +
            "&gameVersion=22&binaryVersion=51&dvs=3&gdw=0&type=19&diff=-&len=-&page=0&total=0&str=" +
            m_levelId;

        m_request.spawn(
            "GDLA Quiet Sync: verify unavailable level",
            web::WebRequest()
                .userAgent("")
                .header("Content-Type", "application/x-www-form-urlencoded")
                .bodyString(body)
                .post(kBoomlingsCatalogue),
            [this](web::WebResponse response) {
                if (!m_menuActive) {
                    return;
                }
                if (response.code() == 403 || response.code() == 429) {
                    releaseClaim(
                        "defer",
                        "The follow-up public type-19 lookup was refused or rate-limited.",
                        true,
                        std::chrono::seconds(0)
                    );
                    return;
                }
                if (!response.ok()) {
                    releaseClaim(
                        "defer",
                        "The follow-up public type-19 lookup failed with HTTP " + std::to_string(response.code()) + ".",
                        true,
                        std::chrono::seconds(0)
                    );
                    return;
                }

                auto textResult = response.string();
                if (!textResult) {
                    releaseClaim("defer", "The type-19 lookup response could not be read.", true, std::chrono::seconds(0));
                    return;
                }
                auto lookup = trim(textResult.unwrap());

                if (lookup == "-1") {
                    releaseClaim(
                        "unavailable",
                        "downloadGJLevel22.php and the public type-19 lookup both returned -1; availability is inconclusive, not proof of deletion.",
                        false,
                        kDownloadInterval
                    );
                    return;
                }

                if (lookup.find('#') == std::string::npos || lookup.find('|') == std::string::npos) {
                    releaseClaim("defer", "The type-19 lookup response was malformed.", true, std::chrono::seconds(0));
                    return;
                }

                auto detail = catalogueContainsId(lookup, m_levelId)
                    ? "The type-19 lookup still found public metadata, but playable data was unavailable; retry later."
                    : "The type-19 lookup returned no matching record. This does not prove deletion; retry later.";

                releaseClaim("unavailable", detail, false, kDownloadInterval);
            }
        );
    }

    void importPlayableLevel() {
        m_busy = true;
        m_importing = true;

        auto payload = matjson::Value::object();
        payload["claimId"] = m_claimId;
        payload["claimToken"] = m_claimToken;
        payload["id"] = m_levelId;
        payload["reportedLevelId"] = m_levelId;
        payload["encodedLevelString"] = m_encodedLevel;
        payload["hash1"] = m_hash1;

        m_request.spawn(
            "GDLA Quiet Sync: submit verified level data",
            web::WebRequest()
                .header("Content-Type", "application/json")
                .bodyJSON(payload)
                .post(std::string(kArchiveApi) + "/levels/mod/import"),
            [this](web::WebResponse response) {
                if (!m_menuActive) {
                    return;
                }
                m_importing = false;

                auto parsed = response.json();
                if (response.ok() && parsed) {
                    auto json = parsed.unwrap();
                    if (json["ok"].asBool().unwrapOr(false) &&
                        json["imported"].asBool().unwrapOr(false)) {
                        log::info("GDLA Quiet Sync imported playable data for level {}.", m_levelId);
                        clearClaim();
                        m_busy = false;
                        setNextAction(kDownloadInterval);
                        return;
                    }
                }

                if (response.code() == 409) {
                    log::debug("GDLA Quiet Sync claim expired or was no longer eligible.");
                    clearClaim();
                    m_busy = false;
                    setNextAction(kDownloadInterval);
                    return;
                }

                releaseClaim(
                    "defer",
                    "The archive rejected or could not confirm the playable-data import (HTTP " +
                        std::to_string(response.code()) + ").",
                    response.code() != 429 && response.code() != 503,
                    std::chrono::seconds(60)
                );
            }
        );
    }

    void releaseClaim(
        std::string outcome,
        std::string detail,
        bool stopSession,
        std::chrono::seconds retryDelay
    ) {
        if (stopSession) {
            m_sessionBlocked = true;
        }

        if (m_claimId.empty() || m_claimToken.empty()) {
            clearClaim();
            m_busy = false;
            m_waitingLookup = false;
            setNextAction(retryDelay);
            return;
        }

        m_busy = true;
        m_waitingLookup = false;
        m_importing = false;

        auto payload = matjson::Value::object();
        payload["claimId"] = m_claimId;
        payload["claimToken"] = m_claimToken;
        payload["outcome"] = std::move(outcome);
        payload["detail"] = std::move(detail);

        m_request.spawn(
            "GDLA Quiet Sync: release claim",
            web::WebRequest()
                .header("Content-Type", "application/json")
                .bodyJSON(payload)
                .post(std::string(kArchiveApi) + "/levels/mod/release"),
            [this, retryDelay](web::WebResponse response) {
                if (response.code() != 200) {
                    log::warn("GDLA Quiet Sync could not confirm claim release (HTTP {}). The lease will expire automatically.", response.code());
                }
                clearClaim();
                m_busy = false;
                m_waitingLookup = false;
                m_importing = false;
                setNextAction(retryDelay);
            }
        );
    }
};

} // namespace


class GDLAStatusButtonSettingV3 : public SettingV3 {
public:
    static Result<std::shared_ptr<SettingV3>> parse(
        std::string const& key,
        std::string const& modID,
        matjson::Value const& json
    ) {
        auto res = std::make_shared<GDLAStatusButtonSettingV3>();
        auto root = checkJson(json, "GDLAStatusButtonSettingV3");
        res->init(key, modID, root);
        res->parseNameAndDescription(root);
        res->parseEnableIf(root);
        root.checkUnknownKeys();
        return root.ok(std::static_pointer_cast<SettingV3>(res));
    }

    bool load(matjson::Value const&) override {
        return true;
    }

    bool save(matjson::Value&) const override {
        return true;
    }

    bool isDefaultValue() const override {
        return true;
    }

    void reset() override {}

    SettingNodeV3* createNode(float width) override;
};

class GDLAStatusButtonNodeV3 : public SettingNodeV3 {
protected:
    ButtonSprite* m_buttonSprite = nullptr;
    CCMenuItemSpriteExtra* m_button = nullptr;

    bool init(std::shared_ptr<GDLAStatusButtonSettingV3> setting, float width) {
        if (!SettingNodeV3::init(setting, width)) {
            return false;
        }

        m_buttonSprite = ButtonSprite::create(
            "Open Import Status",
            "goldFont.fnt",
            "GJ_button_01.png",
            0.8f
        );
        m_buttonSprite->setScale(0.5f);
        m_button = CCMenuItemSpriteExtra::create(
            m_buttonSprite,
            this,
            menu_selector(GDLAStatusButtonNodeV3::onButton)
        );
        this->getButtonMenu()->addChildAtPosition(m_button, Anchor::Center);
        this->getButtonMenu()->setContentWidth(105);
        this->getButtonMenu()->updateLayout();
        this->updateState(nullptr);
        return true;
    }

    void updateState(CCNode* invoker) override {
        SettingNodeV3::updateState(invoker);
        auto shouldEnable = this->getSetting()->shouldEnable();
        m_button->setEnabled(shouldEnable);
        m_buttonSprite->setCascadeColorEnabled(true);
        m_buttonSprite->setCascadeOpacityEnabled(true);
        m_buttonSprite->setOpacity(shouldEnable ? 255 : 155);
        m_buttonSprite->setColor(shouldEnable ? ccWHITE : ccGRAY);
    }

    void onButton(CCObject*) {
        web::openLinkInBrowser(
            "https://theogitty.github.io/gd-level-archive/mod-status.html"
        );
    }

    void onCommit() override {}
    void onResetToDefault() override {}

public:
    static GDLAStatusButtonNodeV3* create(
        std::shared_ptr<GDLAStatusButtonSettingV3> setting,
        float width
    ) {
        auto ret = new GDLAStatusButtonNodeV3();
        if (ret->init(setting, width)) {
            ret->autorelease();
            return ret;
        }
        delete ret;
        return nullptr;
    }

    bool hasUncommittedChanges() const override {
        return false;
    }

    bool hasNonDefaultValue() const override {
        return false;
    }

    std::shared_ptr<GDLAStatusButtonSettingV3> getSetting() const {
        return std::static_pointer_cast<GDLAStatusButtonSettingV3>(
            SettingNodeV3::getSetting()
        );
    }
};

SettingNodeV3* GDLAStatusButtonSettingV3::createNode(float width) {
    return GDLAStatusButtonNodeV3::create(
        std::static_pointer_cast<GDLAStatusButtonSettingV3>(shared_from_this()),
        width
    );
}

$on_mod(Loaded) {
    (void)Mod::get()->registerCustomSettingType(
        "gdla-status-button",
        &GDLAStatusButtonSettingV3::parse
    );
}

class $modify(GDLAQuietSyncMenuLayer, MenuLayer) {
    void onEnter() {
        MenuLayer::onEnter();
        QuietSync::get().onMenuEnter();
        this->schedule(schedule_selector(GDLAQuietSyncMenuLayer::gdlaQuietSyncTick), 1.0f);
    }

    void onExit() {
        this->unschedule(schedule_selector(GDLAQuietSyncMenuLayer::gdlaQuietSyncTick));
        QuietSync::get().onMenuExit();
        MenuLayer::onExit();
    }

    void gdlaQuietSyncTick(float) {
        QuietSync::get().tick();
    }
};
