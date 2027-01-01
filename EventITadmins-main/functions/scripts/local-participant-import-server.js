"use strict";

const http = require("node:http");
const net = require("node:net");
const { URL } = require("node:url");

const PROJECT_ID = "demo-eventitadmins";
const FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080";
const AUTH_EMULATOR_HOST = "127.0.0.1:9099";
const LISTEN_HOST = "127.0.0.1";
const LISTEN_PORT = 8787;
const MAX_BODY_BYTES = 6 * 1024 * 1024;
const ALLOWED_ORIGINS = new Set([
    "http://127.0.0.1:5000",
    "http://localhost:5000"
]);

function configureEmulatorOnlyEnvironment() {
    const expected = {
        GCLOUD_PROJECT: PROJECT_ID,
        GOOGLE_CLOUD_PROJECT: PROJECT_ID,
        FIRESTORE_EMULATOR_HOST,
        FIREBASE_AUTH_EMULATOR_HOST: AUTH_EMULATOR_HOST
    };
    for (const [name, value] of Object.entries(expected)) {
        if (process.env[name] && process.env[name] !== value) {
            throw new Error("既存のFirebase環境設定がEmulator専用設定と一致しません。");
        }
        process.env[name] = value;
    }
    delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
}

function checkLocalPort(port, label) {
    return new Promise((resolve, reject) => {
        const socket = net.createConnection({ host: "127.0.0.1", port });
        socket.setTimeout(1500);
        socket.once("connect", () => {
            socket.destroy();
            resolve();
        });
        socket.once("timeout", () => {
            socket.destroy();
            reject(new Error(`${label} Emulatorに接続できません。`));
        });
        socket.once("error", () => {
            socket.destroy();
            reject(new Error(`${label} Emulatorに接続できません。`));
        });
    });
}

function sendJson(response, statusCode, value) {
    response.writeHead(statusCode, {
        "Cache-Control": "no-store",
        "Content-Type": "application/json; charset=utf-8",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff"
    });
    response.end(JSON.stringify(value));
}

function allowOrigin(request, response) {
    const origin = request.headers.origin;
    if (!ALLOWED_ORIGINS.has(origin)) return false;
    response.setHeader("Access-Control-Allow-Origin", origin);
    response.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    response.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
    response.setHeader("Vary", "Origin");
    return true;
}

function readJson(request) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        let oversized = false;
        request.on("data", chunk => {
            size += chunk.length;
            if (size > MAX_BODY_BYTES) {
                oversized = true;
                chunks.length = 0;
                return;
            }
            if (!oversized) chunks.push(chunk);
        });
        request.on("end", () => {
            if (oversized) {
                reject(Object.assign(new Error("Request is too large."), { statusCode: 413 }));
                return;
            }
            try {
                resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
            } catch {
                reject(Object.assign(new Error("Invalid JSON."), { statusCode: 400 }));
            }
        });
        request.on("error", () => {
            reject(Object.assign(new Error("Request could not be read."), { statusCode: 400 }));
        });
    });
}

async function verifyLocalAdmin(request, auth, db) {
    const authorization = request.headers.authorization || "";
    if (!authorization.startsWith("Bearer ")) {
        const error = new Error("認証が必要です。");
        error.statusCode = 401;
        throw error;
    }

    let user;
    try {
        user = await auth.verifyIdToken(authorization.slice(7).trim(), true);
    } catch {
        const error = new Error("認証情報が無効または期限切れです。");
        error.statusCode = 401;
        throw error;
    }
    if (user.email_verified !== true || typeof user.email !== "string") {
        const error = new Error("確認済みの管理者アカウントが必要です。");
        error.statusCode = 403;
        throw error;
    }

    const admin = await db.collection("adminUsers").doc(user.uid).get();
    if (
        !admin.exists
        || admin.get("active") !== true
        || admin.get("email") !== user.email
    ) {
        const error = new Error("有効な管理者として登録されていません。");
        error.statusCode = 403;
        throw error;
    }
}

function createLocalImportServer({ auth, db, register }) {
    return http.createServer(async (request, response) => {
        if (!allowOrigin(request, response)) {
            sendJson(response, 403, { message: "ローカル開発ページからのみ利用できます。" });
            return;
        }
        if (request.method === "OPTIONS") {
            response.writeHead(204);
            response.end();
            return;
        }

        const url = new URL(request.url, `http://${LISTEN_HOST}:${LISTEN_PORT}`);
        if (request.method !== "POST" || url.pathname !== "/api/participants/import") {
            sendJson(response, 404, { message: "APIが見つかりません。" });
            return;
        }
        if (!String(request.headers["content-type"] || "").startsWith("application/json")) {
            sendJson(response, 415, { message: "JSON形式のリクエストが必要です。" });
            return;
        }

        try {
            await verifyLocalAdmin(request, auth, db);
            const body = await readJson(request);
            const result = await register({ payload: body.payload, targetDb: db });
            const statusCode = result.status === "rejected"
                ? 400
                : result.status === "failed"
                    ? 500
                    : 200;
            sendJson(response, statusCode, result);
        } catch (error) {
            const statusCode = Number.isInteger(error.statusCode) ? error.statusCode : 500;
            if (statusCode === 500) {
                console.error("participant_import_failure", typeof error.code === "string" ? error.code : "unknown");
            }
            sendJson(response, statusCode, {
                message: statusCode === 500
                    ? "Emulatorへの登録を完了できませんでした。"
                    : error.message
            });
        }
    });
}

async function startLocalImportServer() {
    configureEmulatorOnlyEnvironment();
    await Promise.all([
        checkLocalPort(8080, "Firestore"),
        checkLocalPort(9099, "Authentication")
    ]);

    const { initializeApp } = require("firebase-admin/app");
    const { getAuth } = require("firebase-admin/auth");
    const { getFirestore } = require("firebase-admin/firestore");
    const { registerParticipantJson } = require("../participant-json-import");
    const app = initializeApp({ projectId: PROJECT_ID }, "participant-json-import-emulator");
    const server = createLocalImportServer({
        auth: getAuth(app),
        db: getFirestore(app),
        register: registerParticipantJson
    });
    server.listen(LISTEN_PORT, LISTEN_HOST, () => {
        console.log(`Local participant import bridge listening at http://${LISTEN_HOST}:${LISTEN_PORT} (${PROJECT_ID})`);
    });
    return { app, server };
}

if (require.main === module) {
    startLocalImportServer().catch(error => {
        console.error("Local participant import server could not start:", error.message);
        process.exitCode = 1;
    });
}

module.exports = {
    ALLOWED_ORIGINS,
    createLocalImportServer,
    readJson,
    verifyLocalAdmin
};
