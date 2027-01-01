"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const test = require("node:test");
const { sha256 } = require("../domain");

const localEmulatorsAvailable = process.env.FIRESTORE_EMULATOR_HOST === "127.0.0.1:8080"
    && process.env.FIREBASE_AUTH_EMULATOR_HOST === "127.0.0.1:9099";

test("local bridge authenticates an Emulator admin and imports without overwriting", {
    skip: !localEmulatorsAvailable
}, async t => {
    const { deleteApp, initializeApp } = require("firebase-admin/app");
    const { getAuth } = require("firebase-admin/auth");
    const { getFirestore } = require("firebase-admin/firestore");
    const { createLocalImportServer } = require("../scripts/local-participant-import-server");
    const { registerParticipantJson } = require("../participant-json-import");
    const suffix = crypto.randomUUID();
    const email = `json-import-${suffix}@example.test`;
    const password = `Emulator-${suffix}-only`;
    const participantSourceId = `bridge-import-${suffix}`;
    const creatorSourceId = `bridge-auth-${suffix}`;
    const authCode = `BRIDGE-EMULATOR-${suffix}`;
    const payload = {
        schemaVersion: 1,
        sourceProjectId: "eventit-b170f",
        exportedAt: "2026-12-29T11:00:00.000Z",
        participants: [{
            documentId: participantSourceId,
            creatorName: "Bridge Dummy Creator",
            name: "Bridge Dummy Participant",
            Xusername: null,
            age: 20,
            prefecture: "Tokyo",
            authCode,
            message: null,
            privacyAgree: true,
            privacyAgreed: true,
            createdAt: "2026-12-01T01:23:45.000Z",
            question: null
        }],
        creator_auth: [{
            documentId: creatorSourceId,
            authCode,
            creatorName: "Bridge Dummy Creator",
            expiresAt: "2099-12-31T23:59:59.000Z",
            used: true
        }]
    };
    const app = initializeApp({ projectId: "demo-eventitadmins" }, `local-import-bridge-test-${suffix}`);
    const auth = getAuth(app);
    const db = getFirestore(app);
    let uid;
    let server;
    let participantRef;
    let creatorAuthRef;

    try {
        const signUpResponse = await fetch(
            "http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake-api-key",
            {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ email, password, returnSecureToken: true })
            }
        );
        assert.equal(signUpResponse.ok, true, "Auth Emulator sign-up failed");
        const signUp = await signUpResponse.json();
        uid = signUp.localId;
        await auth.updateUser(uid, { emailVerified: true });
        await db.collection("adminUsers").doc(uid).set({
            active: true,
            email,
            role: "admin"
        });

        const signInResponse = await fetch(
            "http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key",
            {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ email, password, returnSecureToken: true })
            }
        );
        assert.equal(signInResponse.ok, true, "Auth Emulator sign-in failed");
        const signIn = await signInResponse.json();

        server = createLocalImportServer({ auth, db, register: registerParticipantJson });
        await new Promise((resolve, reject) => {
            server.once("error", reject);
            server.listen(0, "127.0.0.1", resolve);
        });
        t.after(() => new Promise((resolve, reject) => {
            server.close(error => error ? reject(error) : resolve());
        }));
        const port = server.address().port;
        const endpoint = `http://127.0.0.1:${port}/api/participants/import`;
        const postImport = () => fetch(endpoint, {
            method: "POST",
            headers: {
                Origin: "http://127.0.0.1:5000",
                Authorization: `Bearer ${signIn.idToken}`,
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ payload })
        });

        const firstResponse = await postImport();
        const first = await firstResponse.json();
        assert.equal(firstResponse.status, 200);
        assert.equal(first.registeredParticipants, 1);
        assert.equal(first.registeredCreatorAuth, 1);

        participantRef = db.collection("participants").doc(sha256(`participants/${participantSourceId}`));
        creatorAuthRef = db.collection("creator_auth").doc(sha256(authCode));
        const participant = await participantRef.get();
        const creatorAuth = await creatorAuthRef.get();
        assert.equal(participant.exists, true);
        assert.equal(creatorAuth.exists, true);
        assert.equal(Object.hasOwn(participant.data(), "authCode"), false);
        assert.equal(Object.hasOwn(creatorAuth.data(), "authCode"), false);

        await participantRef.update({ localOnly: "preserve" });
        const secondResponse = await postImport();
        const second = await secondResponse.json();
        assert.equal(secondResponse.status, 200);
        assert.equal(second.registeredParticipants, 0);
        assert.equal(second.registeredCreatorAuth, 0);
        assert.equal(second.skippedParticipants, 1);
        assert.equal(second.skippedCreatorAuth, 1);
        assert.equal((await participantRef.get()).get("localOnly"), "preserve");
    } finally {
        if (participantRef && creatorAuthRef) {
            await Promise.all([participantRef.delete(), creatorAuthRef.delete()]);
        }
        if (uid) {
            await Promise.all([
                db.collection("adminUsers").doc(uid).delete(),
                auth.deleteUser(uid)
            ]);
        }
        await deleteApp(app);
    }
});
