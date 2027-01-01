"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { Timestamp } = require("firebase-admin/firestore");
const { sha256 } = require("../domain");
const { syncParticipantRecords } = require("../participant-sync");
const { assertExecutionIsAuthorized } = require("../scripts/sync-eventit-participants");

function snapshot(path, data) {
    return {
        ref: { path },
        data: () => ({ ...data }),
        get: field => data[field]
    };
}

function createFakeDb() {
    const documents = new Map();
    let writes = 0;
    return {
        documents,
        get writes() {
            return writes;
        },
        collection(name) {
            return {
                doc(id) {
                    const path = `${name}/${id}`;
                    return { path };
                }
            };
        },
        async runTransaction(callback) {
            const pending = [];
            const transaction = {
                async get(ref) {
                    const data = documents.get(ref.path);
                    return {
                        exists: Boolean(data),
                        data: () => data
                    };
                },
                create(ref, data) {
                    pending.push({ ref, data });
                }
            };
            const result = await callback(transaction);
            for (const { ref } of pending) {
                if (documents.has(ref.path)) {
                    throw new Error("already exists");
                }
            }
            for (const { ref, data } of pending) {
                documents.set(ref.path, data);
                writes += 1;
            }
            return result;
        }
    };
}

function sourceRecords() {
    const authCode = "dummy-auth-code";
    const expiresAt = Timestamp.fromDate(new Date(Date.now() + 60_000));
    return {
        participants: [snapshot("participants/source-record-1", {
            creatorName: "Dummy Creator",
            Xusername: null,
            age: 20,
            prefecture: "Tokyo",
            authCode,
            message: null,
            privacyAgree: true,
            privacyAgreed: true,
            createdAt: Timestamp.now(),
            name: "Dummy Participant",
            question: null
        })],
        creatorAuth: [snapshot("creator_auth/source-auth-1", {
            authCode,
            creatorName: "Dummy Creator",
            expiresAt,
            used: true
        })]
    };
}

test("sync creates only missing documents and preserves existing participant operations", async () => {
    const targetDb = createFakeDb();
    const { participants, creatorAuth } = sourceRecords();
    const participantId = sha256(participants[0].ref.path);
    const authCodeHash = sha256(creatorAuth[0].get("authCode"));
    const memberPath = `cards/demo-card/participants/${participantId}`;
    const existingParticipant = {
        name: "Locally managed name",
        localOnlyFlag: "keep-me",
        checkedInAt: "existing-check-in"
    };
    const existingCreatorAuth = { creatorName: "Locally managed creator", localOnlyFlag: true };
    targetDb.documents.set(`participants/${participantId}`, existingParticipant);
    targetDb.documents.set(`creator_auth/${authCodeHash}`, existingCreatorAuth);
    targetDb.documents.set(memberPath, {
        participantId,
        checkedInAt: "existing-check-in",
        receiptNumber: 7
    });

    const first = await syncParticipantRecords({ participants, creatorAuth, targetDb });
    const result = await syncParticipantRecords({ participants, creatorAuth, targetDb });

    assert.equal(result.participants_created, 0);
    assert.equal(result.participants_skipped, 1);
    assert.equal(result.creator_auth_created, 0);
    assert.equal(result.creator_auth_skipped, 1);
    assert.equal(targetDb.writes, 0);
    assert.deepEqual(targetDb.documents.get(`participants/${participantId}`), existingParticipant);
    assert.deepEqual(targetDb.documents.get(`creator_auth/${authCodeHash}`), existingCreatorAuth);
    assert.deepEqual(targetDb.documents.get(memberPath), {
        participantId,
        checkedInAt: "existing-check-in",
        receiptNumber: 7
    });
});

test("sync dry-run reports create candidates without writing", async () => {
    const targetDb = createFakeDb();
    const { participants, creatorAuth } = sourceRecords();

    const result = await syncParticipantRecords({
        participants,
        creatorAuth,
        targetDb,
        dryRun: true
    });

    assert.equal(result.dry_run, true);
    assert.equal(result.participants_created, 0);
    assert.equal(result.participants_would_create, 1);
    assert.equal(result.creator_auth_created, 0);
    assert.equal(result.creator_auth_would_create, 1);
    assert.equal(targetDb.writes, 0);
    assert.equal(targetDb.documents.size, 0);

    const committed = await syncParticipantRecords({ participants, creatorAuth, targetDb });
    assert.equal(committed.participants_created, 1);
    assert.equal(committed.creator_auth_created, 1);
    assert.equal(targetDb.documents.size, 2);
});

test("sync maps omitted optional EventIT participant fields to null", async () => {
    const targetDb = createFakeDb();
    const { participants, creatorAuth } = sourceRecords();
    const sourceData = participants[0].data();
    for (const field of [
        "Xusername", "age", "prefecture", "message", "privacyAgree",
        "privacyAgreed", "createdAt", "question"
    ]) {
        delete sourceData[field];
    }

    await syncParticipantRecords({
        participants: [snapshot(participants[0].ref.path, sourceData)],
        creatorAuth,
        targetDb
    });

    const synced = targetDb.documents.get(`participants/${sha256(participants[0].ref.path)}`);
    for (const field of [
        "Xusername", "age", "prefecture", "message", "privacyAgree",
        "privacyAgreed", "createdAt", "question"
    ]) {
        assert.equal(synced[field], null, `${field} should be normalized to null`);
    }
});

test("invalid source data fails before any target write", async () => {
    const targetDb = createFakeDb();
    const { participants, creatorAuth } = sourceRecords();
    const invalidParticipant = snapshot(participants[0].ref.path, {
        ...participants[0].data(),
        name: 123
    });

    await assert.rejects(
        syncParticipantRecords({
            participants: [invalidParticipant],
            creatorAuth,
            targetDb
        }),
        error => error.statusCode === 422
    );
    assert.equal(targetDb.writes, 0);
    assert.equal(targetDb.documents.size, 0);
});

test("dry-run authorization remains available while writes are disabled", () => {
    const env = {
        GITHUB_ACTIONS: "true",
        GITHUB_REPOSITORY: "sudachilab/EventITadmins-v2-GitHub-",
        GITHUB_REF: "refs/heads/main",
        PARTICIPANT_SYNC_ENABLED: "false",
        GOOGLE_APPLICATION_CREDENTIALS: "/tmp/oidc-credentials.json",
        EVENTIT_SOURCE_PROJECT_ID: "eventit-b170f",
        EVENTITADMINS_PROJECT_ID: "eventitadmins-87e10"
    };

    assert.doesNotThrow(() => assertExecutionIsAuthorized({ dryRun: true, env }));
    assert.throws(() => assertExecutionIsAuthorized({ dryRun: false, env }), /not authorized/);
    assert.throws(() => assertExecutionIsAuthorized({
        dryRun: true,
        env: { ...env, GITHUB_REF: "refs/heads/feature" }
    }), /not authorized/);
    assert.throws(() => assertExecutionIsAuthorized({
        dryRun: true,
        env: { ...env, FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080" }
    }), /emulator endpoint/);
});
