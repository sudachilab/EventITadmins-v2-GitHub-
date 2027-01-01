"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { Timestamp } = require("firebase-admin/firestore");
const { sha256 } = require("../domain");
const { registerParticipantJson } = require("../participant-json-import");

function validPayload() {
    return {
        schemaVersion: 1,
        sourceProjectId: "eventit-b170f",
        exportedAt: "2026-12-29T11:00:00.000Z",
        participants: [{
            documentId: "json-import-participant-001",
            creatorName: "Dummy Creator",
            name: "Dummy Participant",
            Xusername: null,
            age: 20,
            prefecture: "Tokyo",
            authCode: "JSON-IMPORT-DUMMY-CODE",
            message: null,
            privacyAgree: true,
            privacyAgreed: true,
            createdAt: "2026-12-01T01:23:45.000Z",
            question: null
        }],
        creator_auth: [{
            documentId: "json-import-auth-001",
            authCode: "JSON-IMPORT-DUMMY-CODE",
            creatorName: "Dummy Creator",
            expiresAt: "2099-12-31T23:59:59.000Z",
            used: true
        }]
    };
}

function createFakeDb() {
    const documents = new Map();
    let failTransaction = false;
    const db = {
        documents,
        set failTransaction(value) {
            failTransaction = value;
        },
        collection(name) {
            return {
                doc(id) {
                    return { id, path: `${name}/${id}` };
                }
            };
        },
        async runTransaction(callback) {
            const staged = [];
            const transaction = {
                async get(ref) {
                    const value = documents.get(ref.path);
                    return {
                        exists: Boolean(value),
                        data: () => value
                    };
                },
                create(ref, data) {
                    if (documents.has(ref.path) || staged.some(write => write.ref.path === ref.path)) {
                        throw new Error("already exists");
                    }
                    staged.push({ ref, data });
                }
            };
            const result = await callback(transaction);
            if (failTransaction) throw new Error("simulated transaction abort");
            for (const { ref, data } of staged) {
                if (documents.has(ref.path)) throw new Error("transaction conflict");
                documents.set(ref.path, data);
            }
            return result;
        }
    };
    return db;
}

test("registers both collections with deterministic IDs and hashed auth codes", async () => {
    const db = createFakeDb();
    const payload = validPayload();

    const result = await registerParticipantJson({ payload, targetDb: db });
    const participantId = sha256("participants/json-import-participant-001");
    const authCodeHash = sha256("JSON-IMPORT-DUMMY-CODE");
    const participant = db.documents.get(`participants/${participantId}`);
    const creatorAuth = db.documents.get(`creator_auth/${authCodeHash}`);

    assert.equal(result.status, "completed");
    assert.equal(result.registeredParticipants, 1);
    assert.equal(result.registeredCreatorAuth, 1);
    assert.equal(result.skippedParticipants, 0);
    assert.equal(result.skippedCreatorAuth, 0);
    assert.equal(result.errorCount, 0);
    assert.equal(participant.sourceDocumentHash, participantId);
    assert.equal(participant.authCodeHash, authCodeHash);
    assert.equal(participant.createdAt instanceof Timestamp, true);
    assert.equal(Object.hasOwn(participant, "authCode"), false);
    assert.equal(creatorAuth.authCodeHash, authCodeHash);
    assert.equal(creatorAuth.sourceDocumentHash, sha256("creator_auth/json-import-auth-001"));
    assert.equal(Object.hasOwn(creatorAuth, "authCode"), false);
});

test("skips matching existing documents without updating their extra fields", async () => {
    const db = createFakeDb();
    const payload = validPayload();
    const participantId = sha256("participants/json-import-participant-001");

    await registerParticipantJson({ payload, targetDb: db });
    db.documents.get(`participants/${participantId}`).localOnly = "preserve";

    const result = await registerParticipantJson({ payload, targetDb: db });

    assert.equal(result.status, "completed");
    assert.equal(result.registeredParticipants, 0);
    assert.equal(result.registeredCreatorAuth, 0);
    assert.equal(result.skippedParticipants, 1);
    assert.equal(result.skippedCreatorAuth, 1);
    assert.equal(db.documents.get(`participants/${participantId}`).localOnly, "preserve");
});

test("does not create linked records when an existing participant ID conflicts", async () => {
    const db = createFakeDb();
    const payload = validPayload();
    const participantId = sha256("participants/json-import-participant-001");
    db.documents.set(`participants/${participantId}`, { name: "different record" });

    const result = await registerParticipantJson({ payload, targetDb: db });

    assert.equal(result.status, "completed_with_errors");
    assert.equal(result.registeredParticipants, 0);
    assert.equal(result.registeredCreatorAuth, 0);
    assert.equal(result.skippedCreatorAuth, 1);
    assert.ok(result.errors.some(issue => issue.code === "existing_participant_conflict"));
    assert.ok(result.errors.some(issue => issue.code === "related_participant_conflict"));
    assert.equal(db.documents.has(`creator_auth/${sha256("JSON-IMPORT-DUMMY-CODE")}`), false);
});

test("rejects invalid input before any transaction or write", async () => {
    const db = createFakeDb();
    const payload = validPayload();
    delete payload.participants[0].name;

    const result = await registerParticipantJson({ payload, targetDb: db });

    assert.equal(result.status, "rejected");
    assert.equal(result.registeredParticipants, 0);
    assert.equal(result.registeredCreatorAuth, 0);
    assert.ok(result.errorCount > 0);
    assert.equal(db.documents.size, 0);
});

test("an aborted transaction leaves no partial writes", async () => {
    const db = createFakeDb();
    db.failTransaction = true;

    const result = await registerParticipantJson({ payload: validPayload(), targetDb: db });

    assert.equal(result.status, "failed");
    assert.equal(result.registeredParticipants, 0);
    assert.equal(result.registeredCreatorAuth, 0);
    assert.equal(db.documents.size, 0);
});
