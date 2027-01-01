"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const {
    createFirebaseConfigModule,
    createVersionedLocalLoginHtml,
    createVersionedParticipantListHtml,
    getBuildFiles
} = require("../../scripts/prepare-hosting");

const projectRoot = path.resolve(__dirname, "../..");

test("production Pages allowlist excludes local Emulator login assets", () => {
    const files = getBuildFiles({});
    const destinations = files.map(file => file.destination);

    assert.equal(destinations.includes("local-emulator-login.html"), false);
    assert.equal(destinations.includes("js/home/local-emulator-login.js"), false);
    assert.equal(createFirebaseConfigModule({}), "export const firebaseConfig = null;\n");
});

test("local Pages build includes only dummy Emulator config and cache-versioned login", () => {
    const environment = { LOCAL_EMULATOR_LOGIN: "true" };
    const files = getBuildFiles(environment);
    const destinations = files.map(file => file.destination);
    const config = JSON.parse(
        createFirebaseConfigModule(environment)
            .replace("export const firebaseConfig = Object.freeze(", "")
            .replace(/\);\s*$/, "")
    );
    const template = fs.readFileSync(
        path.join(projectRoot, "scripts/local-emulator-login.html"),
        "utf8"
    );
    const helperScript = fs.readFileSync(
        path.join(projectRoot, "scripts/local-emulator-login.js"),
        "utf8"
    );
    const html = createVersionedLocalLoginHtml(template, helperScript);
    const participantListTemplate = fs.readFileSync(
        path.join(projectRoot, "html/home/participant-list.html"),
        "utf8"
    );
    const participantsScript = fs.readFileSync(
        path.join(projectRoot, "js/home/participants.js"),
        "utf8"
    );
    const participantImportScript = fs.readFileSync(
        path.join(projectRoot, "js/home/participant-import.mjs"),
        "utf8"
    );
    const participantListHtml = createVersionedParticipantListHtml(participantListTemplate, {
        "js/home/participants.js": participantsScript,
        "js/home/participant-import.mjs": participantImportScript
    });

    assert.equal(destinations.includes("local-emulator-login.html"), true);
    assert.equal(destinations.includes("js/home/local-emulator-login.js"), true);
    assert.deepEqual(config, {
        apiKey: "fake-api-key",
        authDomain: "demo-eventitadmins.firebaseapp.com",
        projectId: "demo-eventitadmins",
        appId: "1:123456789:web:local-emulator"
    });
    assert.match(html, /local-emulator-login\.js\?version=[a-f0-9]{16}/);
    assert.match(html, /Cache-Control/);
    assert.match(helperScript, /firebase-config\.js\?emulator=\$\{Date\.now\(\)\}/);
    assert.match(participantListHtml, /participants\.js\?version=[a-f0-9]{16}/);
    assert.match(participantListHtml, /participant-import\.mjs\?version=[a-f0-9]{16}/);
    assert.match(participantImportScript, /firebase-auth\.js\?emulator=\$\{Date\.now\(\)\}/);
});

test("local Emulator login assets are refused for GitHub Actions and configured Firebase builds", () => {
    assert.throws(
        () => getBuildFiles({ LOCAL_EMULATOR_LOGIN: "true", GITHUB_ACTIONS: "true" }),
        /cannot be generated in GitHub Actions/
    );
    assert.throws(
        () => createFirebaseConfigModule({
            LOCAL_EMULATOR_LOGIN: "true",
            FIREBASE_PROJECT_ID: "production-project"
        }),
        /Unset Firebase Web settings/
    );
});
