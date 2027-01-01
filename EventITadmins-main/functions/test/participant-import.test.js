"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { sha256 } = require("../domain");

async function preview(input, now) {
    const { previewParticipantImport } = await import("../../js/home/participant-import.mjs");
    return previewParticipantImport(input, now);
}

const validImport = {
    schemaVersion: 1,
    sourceProjectId: "eventit-b170f",
    exportedAt: "2026-12-29T11:00:00.000Z",
    participants: [{
        documentId: "source-participant-001",
        creatorName: "Dummy Creator",
        name: "Dummy Participant",
        Xusername: null,
        age: 20,
        prefecture: "Tokyo",
        authCode: "DUMMY-ONLY",
        message: null,
        privacyAgree: true,
        privacyAgreed: true,
        createdAt: "2026-12-01T01:23:45.000Z",
        question: null
    }],
    creator_auth: [{
        documentId: "source-auth-001",
        authCode: "DUMMY-ONLY",
        creatorName: "Dummy Creator",
        expiresAt: "2099-12-31T23:59:59.000Z",
        used: true
    }]
};

test("preview validates v1 records and matches the existing participant ID hash", async () => {
    const result = await preview(JSON.stringify(validImport), new Date("2026-12-29T12:00:00.000Z"));

    assert.equal(result.errors.length, 0);
    assert.equal(result.validParticipants, 1);
    assert.equal(result.targetIds[0].targetId, sha256("participants/source-participant-001"));
    assert.equal(result.existingDatabaseChecked, false);
    assert.equal(JSON.stringify(result).includes("DUMMY-ONLY"), false);
    assert.equal(JSON.stringify(result).includes("Dummy Participant"), false);
});

test("preview reports duplicate document IDs without exposing record contents", async () => {
    const duplicatedImport = {
        ...validImport,
        participants: [...validImport.participants, { ...validImport.participants[0] }]
    };
    const result = await preview(duplicatedImport, new Date("2026-12-29T12:00:00.000Z"));

    assert.equal(result.duplicateDocumentIds, 1);
    assert.equal(result.validParticipants, 0);
    assert.equal(result.errors.filter(issue => issue.code === "duplicate_document_id").length, 2);
    assert.equal(JSON.stringify(result).includes("DUMMY-ONLY"), false);
});

test("preview rejects missing fields, invalid timestamps, and unmatched auth codes", async () => {
    const invalidImport = {
        ...validImport,
        participants: [{
            ...validImport.participants[0],
            name: 7,
            createdAt: "not-a-date",
            authCode: "NOT-IN-CREATOR-AUTH"
        }]
    };
    const result = await preview(invalidImport, new Date("2026-12-29T12:00:00.000Z"));

    assert.equal(result.invalidParticipants, 1);
    assert.ok(result.errors.some(issue => issue.field === "name" && issue.code === "invalid_type"));
    assert.ok(result.errors.some(issue => issue.field === "createdAt" && issue.code === "invalid_type"));
    assert.ok(result.errors.some(issue => issue.code === "creator_auth_not_found"));
    assert.equal(JSON.stringify(result).includes("NOT-IN-CREATOR-AUTH"), false);
});

test("preview hides JSON syntax details and does not access Firestore", async () => {
    const result = await preview("{not valid JSON: DUMMY-ONLY");

    assert.deepEqual(result.errors.map(issue => issue.code), ["invalid_json"]);
    assert.equal(JSON.stringify(result).includes("DUMMY-ONLY"), false);
    assert.equal(result.existingDatabaseChecked, false);
});

test("preview counts unused creator records and rejects duplicate creator document IDs", async () => {
    const payload = {
        ...validImport,
        creator_auth: [
            ...validImport.creator_auth,
            {
                ...validImport.creator_auth[0],
                authCode: "UNREFERENCED-DUMMY",
                creatorName: "Other Dummy"
            }
        ]
    };
    const result = await preview(payload, new Date("2026-12-29T12:00:00.000Z"));

    assert.equal(result.unreferencedCreatorAuth, 1);
    assert.equal(result.duplicateCreatorAuthDocumentIds, 1);
    assert.ok(result.errors.some(issue =>
        issue.section === "creator_auth" && issue.code === "duplicate_document_id"
    ));
    assert.equal(JSON.stringify(result).includes("UNREFERENCED-DUMMY"), false);
});

test("preview enforces the atomic transaction record limit", async () => {
    const payload = {
        ...validImport,
        participants: Array.from({ length: 400 }, (_, index) => ({
            ...validImport.participants[0],
            documentId: `limit-participant-${index}`
        }))
    };
    const result = await preview(payload, new Date("2026-12-29T12:00:00.000Z"));

    assert.ok(result.errors.some(issue => issue.code === "transaction_limit_exceeded"));
});
