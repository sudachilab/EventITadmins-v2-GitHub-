"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const test = require("node:test");
const { sha256 } = require("../domain");

const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST || "";
const localEmulatorAvailable = /^(127\.0\.0\.1|localhost):\d+$/.test(emulatorHost);

test("participant JSON import is atomic and create-only in a local Firestore Emulator", {
    skip: !localEmulatorAvailable
}, async () => {
    const { deleteApp, initializeApp } = require("firebase-admin/app");
    const { getFirestore } = require("firebase-admin/firestore");
    const { registerParticipantJson } = require("../participant-json-import");
    const suffix = crypto.randomUUID();
    const sourceParticipantId = `emulator-import-${suffix}`;
    const sourceAuthId = `emulator-auth-${suffix}`;
    const authCode = `EMULATOR-DUMMY-${suffix}`;
    const payload = {
        schemaVersion: 1,
        sourceProjectId: "eventit-b170f",
        exportedAt: "2026-12-29T11:00:00.000Z",
        participants: [{
            documentId: sourceParticipantId,
            creatorName: "Emulator Dummy Creator",
            name: "Emulator Dummy Participant",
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
            documentId: sourceAuthId,
            authCode,
            creatorName: "Emulator Dummy Creator",
            expiresAt: "2099-12-31T23:59:59.000Z",
            used: true
        }]
    };
    const app = initializeApp({
        projectId: `demo-eventitadmins-import-test-${process.pid}`
    }, `participant-import-test-${suffix}`);
    const db = getFirestore(app);
    const participantRef = db.collection("participants").doc(sha256(`participants/${sourceParticipantId}`));
    const creatorAuthRef = db.collection("creator_auth").doc(sha256(authCode));
    const conflictParticipantId = `emulator-conflict-${suffix}`;
    const conflictAuthCode = `EMULATOR-CONFLICT-${suffix}`;
    const conflictParticipantRef = db.collection("participants").doc(
        sha256(`participants/${conflictParticipantId}`)
    );
    const conflictCreatorAuthRef = db.collection("creator_auth").doc(sha256(conflictAuthCode));

    try {
        const first = await registerParticipantJson({ payload, targetDb: db });
        assert.equal(first.status, "completed");
        assert.equal(first.registeredParticipants, 1);
        assert.equal(first.registeredCreatorAuth, 1);

        const importedParticipant = await participantRef.get();
        const importedCreatorAuth = await creatorAuthRef.get();
        assert.equal(importedParticipant.exists, true);
        assert.equal(importedCreatorAuth.exists, true);
        assert.equal(importedParticipant.get("authCodeHash"), sha256(authCode));
        assert.equal(importedCreatorAuth.get("authCodeHash"), sha256(authCode));
        assert.equal(Object.hasOwn(importedParticipant.data(), "authCode"), false);
        assert.equal(Object.hasOwn(importedCreatorAuth.data(), "authCode"), false);

        await participantRef.update({ localOnly: "preserve" });
        const second = await registerParticipantJson({ payload, targetDb: db });
        assert.equal(second.status, "completed");
        assert.equal(second.registeredParticipants, 0);
        assert.equal(second.registeredCreatorAuth, 0);
        assert.equal(second.skippedParticipants, 1);
        assert.equal(second.skippedCreatorAuth, 1);
        assert.equal((await participantRef.get()).get("localOnly"), "preserve");

        await conflictParticipantRef.set({ name: "Existing dummy record" });
        const conflictPayload = {
            ...payload,
            participants: [{
                ...payload.participants[0],
                documentId: conflictParticipantId,
                authCode: conflictAuthCode
            }],
            creator_auth: [{
                ...payload.creator_auth[0],
                documentId: `${sourceAuthId}-conflict`,
                authCode: conflictAuthCode
            }]
        };
        const conflict = await registerParticipantJson({ payload: conflictPayload, targetDb: db });
        assert.equal(conflict.status, "completed_with_errors");
        assert.equal(conflict.registeredParticipants, 0);
        assert.equal(conflict.registeredCreatorAuth, 0);
        assert.equal((await conflictParticipantRef.get()).get("name"), "Existing dummy record");
        assert.equal((await conflictCreatorAuthRef.get()).exists, false);
    } finally {
        await Promise.all([
            participantRef.delete(),
            creatorAuthRef.delete(),
            conflictParticipantRef.delete(),
            conflictCreatorAuthRef.delete()
        ]);
        await deleteApp(app);
    }
});
