const fs = require("node:fs/promises");
const crypto = require("node:crypto");
const path = require("node:path");

const projectRoot = path.resolve(__dirname, "..");
const publicRoot = path.join(projectRoot, "pages-public");
const publicFiles = [
    "html/home/index.html",
    "html/home/main.html",
    "html/home/management.html",
    "html/home/management-detail.html",
    "html/home/card-list.html",
    "html/home/participant-list.html",
    "html/home/participant-detail.html",
    "html/home/session-list.html",
    "html/home/session-create.html",
    "html/home/session-detail.html",
    "html/home/qr-generate.html",
    "html/home/qrhixyouzi.html",
    "html/home/qr-entry.html",
    "html/home/sixyugou.html",
    "html/home/rollcall.html",
    "html/home/attendance-detail.html",
    "html/home/qryomitori.html",
    "html/home/module/header/header.html",
    "css/home/login.css",
    "css/home/index.css",
    "css/home/admin-pages.css",
    "css/home/qr-admin.css",
    "css/home/module/header/header.css",
    "js/home/login.js",
    "js/home/firebase-auth.js",
    "js/home/site-path.js",
    "js/home/module/headermodule/headermodule.js",
    "js/home/api-client.js",
    "js/home/spark-data.mjs",
    "js/home/dashboard.js",
    "js/home/admin-pages.js",
    "js/home/management.js",
    "js/home/cards.js",
    "js/home/participants.js",
    "js/home/participant-import.mjs",
    "js/home/participant-detail.js",
    "js/home/sessions.js",
    "js/home/session-detail.js",
    "js/home/qr-generate.js",
    "js/home/vendor/qrcode.js",
    "js/home/attendance-list.js",
    "js/home/rollcalls.js",
    "js/home/attendance-detail.js"
];
const localOnlyFiles = [
    { source: "scripts/local-emulator-login.html", destination: "local-emulator-login.html" },
    { source: "scripts/local-emulator-login.js", destination: "js/home/local-emulator-login.js" }
];
const localLoginVersionPlaceholder = "__LOCAL_EMULATOR_LOGIN_VERSION__";
const participantVersions = [
    { placeholder: "__PARTICIPANTS_VERSION__", source: "js/home/participants.js" },
    { placeholder: "__PARTICIPANT_IMPORT_VERSION__", source: "js/home/participant-import.mjs" }
];
const rootEntry = [
    "<!doctype html>",
    '<html lang="ja">',
    "<head>",
    '    <meta charset="UTF-8">',
    '    <meta name="viewport" content="width=device-width, initial-scale=1">',
    '    <meta http-equiv="refresh" content="0;url=./html/home/index.html">',
    "    <title>EventITadmins</title>",
    "</head>",
    "<body>",
    '    <p><a href="./html/home/index.html">ログイン画面へ進む</a></p>',
    "</body>",
    "</html>",
    ""
].join("\n");

function createFirebaseConfigModule(environment = process.env) {
    const required = [
        "FIREBASE_API_KEY",
        "FIREBASE_AUTH_DOMAIN",
        "FIREBASE_PROJECT_ID",
        "FIREBASE_APP_ID"
    ];
    if (environment.LOCAL_EMULATOR_LOGIN === "true") {
        if (environment.GITHUB_ACTIONS === "true") {
            throw new Error("Local Emulator login assets cannot be generated in GitHub Actions.");
        }
        if (required.some(name => environment[name]?.trim())) {
            throw new Error("Unset Firebase Web settings before creating a local Emulator build.");
        }
        return `export const firebaseConfig = Object.freeze(${JSON.stringify({
            apiKey: "fake-api-key",
            authDomain: "demo-eventitadmins.firebaseapp.com",
            projectId: "demo-eventitadmins",
            appId: "1:123456789:web:local-emulator"
        })});\n`;
    }

    const values = Object.fromEntries(required.map(name => [name, environment[name]?.trim() || ""]));
    const missing = required.filter(name => !values[name]);

    if (missing.length === required.length && environment.GITHUB_ACTIONS !== "true") {
        return "export const firebaseConfig = null;\n";
    }
    if (missing.length) {
        throw new Error(`Missing Firebase Actions secrets: ${missing.join(", ")}`);
    }

    const config = {
        apiKey: values.FIREBASE_API_KEY,
        authDomain: values.FIREBASE_AUTH_DOMAIN,
        projectId: values.FIREBASE_PROJECT_ID,
        appId: values.FIREBASE_APP_ID
    };
    return `export const firebaseConfig = Object.freeze(${JSON.stringify(config)});\n`;
}

function getBuildFiles(environment = process.env) {
    const files = publicFiles.map(file => ({ source: file, destination: file }));
    if (environment.LOCAL_EMULATOR_LOGIN !== "true") return files;
    if (environment.GITHUB_ACTIONS === "true") {
        throw new Error("Local Emulator login assets cannot be generated in GitHub Actions.");
    }
    return files.concat(localOnlyFiles);
}

function createVersionedLocalLoginHtml(template, helperScript) {
    if (template.split(localLoginVersionPlaceholder).length !== 2) {
        throw new Error("Local Emulator login template must contain exactly one version placeholder.");
    }
    const version = contentVersion(helperScript);
    return template.replace(localLoginVersionPlaceholder, version);
}

function createVersionedParticipantListHtml(template, sources) {
    let html = template;
    for (const { placeholder, source } of participantVersions) {
        if (html.split(placeholder).length !== 2 || typeof sources[source] !== "string") {
            throw new Error(`Participant list template or source is missing: ${source}`);
        }
        html = html.replace(placeholder, contentVersion(sources[source]));
    }
    return html;
}

function contentVersion(source) {
    return crypto.createHash("sha256").update(source).digest("hex").slice(0, 16);
}

async function preparePages() {
    const buildFiles = getBuildFiles();
    if (new Set(publicFiles).size !== publicFiles.length) {
        throw new Error("Pages allowlist contains duplicate paths.");
    }

    for (const file of buildFiles) {
        const source = path.resolve(projectRoot, file.source);
        if (!source.startsWith(`${projectRoot}${path.sep}`)) {
            throw new Error(`Pages path escapes the project: ${file.source}`);
        }
        const stat = await fs.stat(source);
        if (!stat.isFile()) {
            throw new Error(`Pages source is not a file: ${file.source}`);
        }
    }

    const firebaseConfigModule = createFirebaseConfigModule();
    const participantListSources = Object.fromEntries(await Promise.all(
        participantVersions.map(async ({ source }) => [
            source,
            await fs.readFile(path.join(projectRoot, source), "utf8")
        ])
    ));
    const helperScript = process.env.LOCAL_EMULATOR_LOGIN === "true"
        ? await fs.readFile(path.join(projectRoot, "scripts/local-emulator-login.js"), "utf8")
        : null;
    await fs.rm(publicRoot, { recursive: true, force: true });
    await fs.mkdir(publicRoot, { recursive: true });

    for (const file of buildFiles) {
        const source = path.resolve(projectRoot, file.source);
        const destination = path.join(publicRoot, file.destination);
        await fs.mkdir(path.dirname(destination), { recursive: true });
        if (file.source === "scripts/local-emulator-login.html") {
            const template = await fs.readFile(source, "utf8");
            await fs.writeFile(
                destination,
                createVersionedLocalLoginHtml(template, helperScript),
                "utf8"
            );
        } else if (file.source === "html/home/participant-list.html") {
            const template = await fs.readFile(source, "utf8");
            await fs.writeFile(
                destination,
                createVersionedParticipantListHtml(template, participantListSources),
                "utf8"
            );
        } else {
            await fs.copyFile(source, destination);
        }
    }
    await fs.writeFile(path.join(publicRoot, "index.html"), rootEntry, "utf8");
    await fs.writeFile(
        path.join(publicRoot, "js/home/firebase-config.js"),
        firebaseConfigModule,
        "utf8"
    );

    console.log(`Prepared ${buildFiles.length + 2} Pages files in pages-public/.`);
    console.log("index.html (generated root fallback)");
    buildFiles.forEach(file => console.log(file.destination));
    console.log("js/home/firebase-config.js (generated Firebase Web config)");
}

module.exports = preparePages;
module.exports.createFirebaseConfigModule = createFirebaseConfigModule;
module.exports.createVersionedParticipantListHtml = createVersionedParticipantListHtml;
module.exports.createVersionedLocalLoginHtml = createVersionedLocalLoginHtml;
module.exports.getBuildFiles = getBuildFiles;

if (require.main === module) {
    preparePages().catch(error => {
        console.error("Could not prepare GitHub Pages files:", error);
        process.exitCode = 1;
    });
}
