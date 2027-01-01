"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const test = require("node:test");
const { Timestamp } = require("firebase-admin/firestore");
const { sha256 } = require("../domain");
const { syncParticipantRecords } = require("../participant-sync");

const localEmulatorAvailable = /^(127\.0\.0\.1|localhost):\d+$/.test(
    process.env.FIRESTORE_EMULATOR_HOST || ""
);

function snapshot(path, data) {
    return {
        ref: { path },
        data: () => ({ ...data }),
        get: field => data[field]
    };
}

test("EventIT-shaped dummy data supports dry-run and create-only sync in Firestore Emulator", {
    skip: !localEmulatorAvailable
}, async () => {
    const { deleteApp, initializeApp } = require("firebase-admin/app");
    const { getFirestore } = require("firebase-admin/firestore");
    const suffix = crypto.randomUUID();
    const app = initializeApp(
        { projectId: `demo-eventitadmins-sync-${suffix}` },
        `participant-sync-emulator-${suffix}`
    );
    const db = getFirestore(app);
    const existingAuthCode = `SYNC-DUMMY-EXISTING-${suffix}`;
    const newAuthCode = `SYNC-DUMMY-NEW-${suffix}`;
    const expiresAt = Timestamp.fromDate(new Date(Date.now() + 60_000));
    const sourceParticipants = [
        snapshot(`participants/existing-${suffix}`, {
            creatorName: "Dummy EventIT Creator",
            name: "Dummy Existing Participant",
            Xusername: "dummy_x",
            age: 20,
            prefecture: "Tokyo",
            authCode: existingAuthCode,
            message: null,
            privacyAgree: true,
            privacyAgreed: true,
            createdAt: Timestamp.now(),
            question: "Dummy question"
        }),
        snapshot(`participants/new-${suffix}`, {
            creatorName: "Dummy EventIT Creator",
            name: "Dummy New Participant",
            authCode: newAuthCode,
            age: 21
        })
    ];
    const sourceCreatorAuth = [
        snapshot(`creator_auth/existing-${suffix}`, {
            authCode: existingAuthCode,
            creatorName: "Dummy EventIT Creator",
            expiresAt,
            used: true
        }),
        snapshot(`creator_auth/new-${suffix}`, {
            authCode: newAuthCode,
            creatorName: "Dummy EventIT Creator",
            expiresAt,
            used: true
        })
    ];
    const existingParticipantRef = db.collection("participants")
        .doc(sha256(sourceParticipants[0].ref.path));
    const newParticipantRef = db.collection("participants")
        .doc(sha256(sourceParticipants[1].ref.path));
    const existingAuthRef = db.collection("creator_auth").doc(sha256(existingAuthCode));
    const newAuthRef = db.collection("creator_auth").doc(sha256(newAuthCode));
    const existingParticipant = { name: "Locally managed participant", checkedInAt: "preserve" };
    const existingAuth = { creatorName: "Locally managed creator", localOnly: true };

    try {
        await Promise.all([
            existingParticipantRef.set(existingParticipant),
            existingAuthRef.set(existingAuth)
        ]);

        const preview = await syncParticipantRecords({
            participants: sourceParticipants,
            creatorAuth: sourceCreatorAuth,
            targetDb: db,
            dryRun: true
        });
        assert.equal(preview.dry_run, true);
        assert.equal(preview.participants_would_create, 1);
        assert.equal(preview.participants_skipped, 1);
        assert.equal(preview.creator_auth_would_create, 1);
        assert.equal(preview.creator_auth_skipped, 1);
        assert.equal(preview.participants_created, 0);
        assert.equal(preview.creator_auth_created, 0);
        assert.equal((await newParticipantRef.get()).exists, false);
        assert.equal((await newAuthRef.get()).exists, false);
        assert.deepEqual((await existingParticipantRef.get()).data(), existingParticipant);
        assert.deepEqual((await existingAuthRef.get()).data(), existingAuth);

        const committed = await syncParticipantRecords({
            participants: sourceParticipants,
            creatorAuth: sourceCreatorAuth,
            targetDb: db
        });
        assert.equal(committed.participants_created, 1);
        assert.equal(committed.participants_skipped, 1);
        assert.equal(committed.creator_auth_created, 1);
        assert.equal(committed.creator_auth_skipped, 1);
        assert.equal((await newParticipantRef.get()).get("name"), "Dummy New Participant");
        assert.equal((await newParticipantRef.get()).get("age"), 21);
        assert.equal((await newParticipantRef.get()).get("Xusername"), null);
        assert.equal(Object.hasOwn((await newParticipantRef.get()).data(), "authCode"), false);
        assert.deepEqual((await existingParticipantRef.get()).data(), existingParticipant);
        assert.deepEqual((await existingAuthRef.get()).data(), existingAuth);

        const changedSource = snapshot(sourceParticipants[1].ref.path, {
            ...sourceParticipants[1].data(),
            name: "Changed source value"
        });
        const repeated = await syncParticipantRecords({
            participants: [sourceParticipants[0], changedSource],
            creatorAuth: sourceCreatorAuth,
            targetDb: db
        });
        assert.equal(repeated.participants_created, 0);
        assert.equal(repeated.participants_skipped, 2);
        assert.equal((await newParticipantRef.get()).get("name"), "Dummy New Participant");
    } finally {
        await Promise.all([
            existingParticipantRef.delete(),
            newParticipantRef.delete(),
            existingAuthRef.delete(),
            newAuthRef.delete()
        ]);
        await deleteApp(app);
    }
});
