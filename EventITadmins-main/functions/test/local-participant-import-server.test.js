"use strict";

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const test = require("node:test");
const { createLocalImportServer } = require("../scripts/local-participant-import-server");

async function listen(server) {
    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    return server.address().port;
}

async function close(server) {
    await new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
    });
}

function createMocks() {
    const calls = [];
    return {
        calls,
        auth: {
            async verifyIdToken(token, checkRevoked) {
                assert.equal(token, "emulator-test-token");
                assert.equal(checkRevoked, true);
                return {
                    uid: "local-admin",
                    email: "admin@example.test",
                    email_verified: true
                };
            }
        },
        db: {
            collection(name) {
                assert.equal(name, "adminUsers");
                return {
                    doc(uid) {
                        assert.equal(uid, "local-admin");
                        return {
                            async get() {
                                return {
                                    exists: true,
                                    get: field => ({
                                        active: true,
                                        email: "admin@example.test"
                                    })[field]
                                };
                            }
                        };
                    }
                };
            }
        },
        async register(input) {
            calls.push(input);
            return {
                status: "completed",
                registeredParticipants: 1,
                registeredCreatorAuth: 1,
                skippedParticipants: 0,
                skippedCreatorAuth: 0,
                errorCount: 0,
                errors: []
            };
        }
    };
}

test("local import server authenticates an active admin and returns safe counts", async t => {
    const mocks = createMocks();
    const server = createLocalImportServer(mocks);
    t.after(() => close(server));
    const port = await listen(server);
    const response = await fetch(`http://127.0.0.1:${port}/api/participants/import`, {
        method: "POST",
        headers: {
            Origin: "http://127.0.0.1:5000",
            Authorization: "Bearer emulator-test-token",
            "Content-Type": "application/json"
        },
        body: JSON.stringify({ payload: { schemaVersion: 1 } })
    });
    const result = await response.json();

    assert.equal(response.status, 200);
    assert.equal(response.headers.get("access-control-allow-origin"), "http://127.0.0.1:5000");
    assert.equal(result.registeredParticipants, 1);
    assert.equal(mocks.calls.length, 1);
});

test("local import server rejects non-local browser origins before authorization or writes", async t => {
    const mocks = createMocks();
    const server = createLocalImportServer(mocks);
    t.after(() => close(server));
    const port = await listen(server);
    const response = await fetch(`http://127.0.0.1:${port}/api/participants/import`, {
        method: "POST",
        headers: {
            Origin: "https://example.invalid",
            Authorization: "Bearer emulator-test-token",
            "Content-Type": "application/json"
        },
        body: JSON.stringify({ payload: {} })
    });

    assert.equal(response.status, 403);
    assert.equal(mocks.calls.length, 0);
});

test("local import server rejects unregistered or inactive admins", async t => {
    const mocks = createMocks();
    mocks.db.collection = () => ({
        doc: () => ({
            async get() {
                return { exists: false };
            }
        })
    });
    const server = createLocalImportServer(mocks);
    t.after(() => close(server));
    const port = await listen(server);
    const response = await fetch(`http://127.0.0.1:${port}/api/participants/import`, {
        method: "POST",
        headers: {
            Origin: "http://127.0.0.1:5000",
            Authorization: "Bearer emulator-test-token",
            "Content-Type": "application/json"
        },
        body: JSON.stringify({ payload: {} })
    });

    assert.equal(response.status, 403);
    assert.equal(mocks.calls.length, 0);
});

test("local import server refuses non-demo Firebase project settings", () => {
    const scriptPath = path.resolve(__dirname, "../scripts/local-participant-import-server.js");
    const child = spawnSync(process.execPath, [scriptPath], {
        encoding: "utf8",
        env: {
            ...process.env,
            GCLOUD_PROJECT: "eventitadmins-87e10",
            GOOGLE_CLOUD_PROJECT: "eventitadmins-87e10"
        }
    });

    assert.equal(child.status, 1);
    assert.match(child.stderr, /Emulator専用設定と一致しません/);
});
