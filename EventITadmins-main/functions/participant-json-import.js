"use strict";

const { Timestamp } = require("firebase-admin/firestore");
const { sha256 } = require("./domain");
const { validateSource } = require("./participant-sync");

const MAX_TRANSACTION_RECORDS = 400;
const previewModule = import("../js/home/participant-import.mjs");

function createSnapshot(collection, record, dateField) {
    const data = {
        ...record,
        [dateField]: Timestamp.fromDate(new Date(record[dateField]))
    };
    return {
        ref: { path: `${collection}/${record.documentId}` },
        data: () => data,
        get: field => data[field]
    };
}

function sameValue(left, right) {
    if (left && typeof left.isEqual === "function") {
        return left.isEqual(right);
    }
    return left === right;
}

function matchesImportedFields(snapshot, expected) {
    const current = snapshot.data();
    return Object.entries(expected).every(([field, value]) =>
        field === "syncedAt" || sameValue(current[field], value)
    );
}

function addSafeError(errors, section, recordNumber, code) {
    errors.push({ section, recordNumber, code });
}

function emptyCounts(participantCount, creatorAuthCount) {
    return {
        registeredParticipants: 0,
        registeredCreatorAuth: 0,
        skippedParticipants: 0,
        skippedCreatorAuth: 0,
        errorCount: 0,
        errors: [],
        participantCount,
        creatorAuthCount
    };
}

async function prepareRecords(payload, targetDb, now) {
    const { previewParticipantImport } = await previewModule;
    const preview = await previewParticipantImport(payload, now);
    const participantCount = Array.isArray(payload && payload.participants)
        ? payload.participants.length
        : 0;
    const creatorAuthCount = Array.isArray(payload && payload.creator_auth)
        ? payload.creator_auth.length
        : 0;
    const result = emptyCounts(participantCount, creatorAuthCount);

    if (preview.errors.length) {
        result.status = "rejected";
        result.errors = preview.errors.map(issue => ({
            section: issue.section,
            recordNumber: issue.recordNumber,
            field: issue.field,
            code: issue.code
        }));
        result.errorCount = result.errors.length;
        return { result };
    }
    if (participantCount + creatorAuthCount > MAX_TRANSACTION_RECORDS) {
        result.status = "rejected";
        result.errorCount = 1;
        result.errors = [{
            section: "file",
            recordNumber: null,
            field: null,
            code: "transaction_limit_exceeded"
        }];
        return { result };
    }

    const participants = payload.participants.map(record =>
        createSnapshot("participants", record, "createdAt")
    );
    const creatorAuth = payload.creator_auth.map(record =>
        createSnapshot("creator_auth", record, "expiresAt")
    );
    validateSource(participants, creatorAuth);

    const syncedAt = Timestamp.now();
    const authEntries = await Promise.all(payload.creator_auth.map(async (record, index) => {
        const authCodeHash = sha256(record.authCode);
        const id = authCodeHash;
        return {
            section: "creator_auth",
            recordNumber: index + 1,
            authCodeHash,
            ref: targetDb.collection("creator_auth").doc(id),
            data: {
                authCodeHash,
                creatorName: record.creatorName,
                expiresAt: Timestamp.fromDate(new Date(record.expiresAt)),
                used: record.used,
                sourceDocumentHash: sha256(`creator_auth/${record.documentId}`),
                syncedAt
            }
        };
    }));
    const participantEntries = await Promise.all(payload.participants.map(async (record, index) => {
        const id = sha256(`participants/${record.documentId}`);
        const authCodeHash = sha256(record.authCode);
        return {
            section: "participants",
            recordNumber: index + 1,
            authCodeHash,
            ref: targetDb.collection("participants").doc(id),
            data: {
                sourceDocumentHash: id,
                creatorName: record.creatorName,
                Xusername: record.Xusername,
                age: record.age,
                prefecture: record.prefecture,
                authCodeHash,
                message: record.message,
                privacyAgree: record.privacyAgree,
                privacyAgreed: record.privacyAgreed,
                createdAt: Timestamp.fromDate(new Date(record.createdAt)),
                name: record.name,
                question: record.question,
                syncedAt
            }
        };
    }));
    return { authEntries, participantEntries, result };
}

async function registerParticipantJson({ payload, targetDb, now = new Date() }) {
    const prepared = await prepareRecords(payload, targetDb, now);
    if (prepared.result.status === "rejected") return prepared.result;

    const { authEntries, participantEntries, result } = prepared;
    const authGroups = new Map(authEntries.map(entry => [entry.authCodeHash, {
        entry,
        referenced: false,
        invalid: false,
        failureReason: null
    }]));
    for (const entry of participantEntries) {
        const group = authGroups.get(entry.authCodeHash);
        group.referenced = true;
    }

    try {
        return await targetDb.runTransaction(async transaction => {
            const entries = [...authEntries, ...participantEntries];
            const snapshots = await Promise.all(entries.map(entry => transaction.get(entry.ref)));
            const snapshotByPath = new Map(entries.map((entry, index) => [
                entry.ref.path,
                snapshots[index]
            ]));
            const transactionResult = {
                ...emptyCounts(result.participantCount, result.creatorAuthCount),
                status: "completed"
            };
            const transactionErrors = [];
            const pendingParticipantEntries = [];
            const pendingAuthEntries = [];

            for (const entry of authEntries) {
                const snapshot = snapshotByPath.get(entry.ref.path);
                const group = authGroups.get(entry.authCodeHash);
                if (!group.referenced) {
                    transactionResult.skippedCreatorAuth += 1;
                    continue;
                }
                if (!snapshot.exists) {
                    pendingAuthEntries.push(entry);
                } else if (matchesImportedFields(snapshot, entry.data)) {
                    transactionResult.skippedCreatorAuth += 1;
                } else {
                    group.invalid = true;
                    group.failureReason = "creator_auth";
                    addSafeError(transactionErrors, entry.section, entry.recordNumber, "existing_creator_auth_conflict");
                }
            }

            for (const entry of participantEntries) {
                const snapshot = snapshotByPath.get(entry.ref.path);
                const group = authGroups.get(entry.authCodeHash);
                if (!snapshot.exists) {
                    pendingParticipantEntries.push(entry);
                } else if (matchesImportedFields(snapshot, entry.data)) {
                    transactionResult.skippedParticipants += 1;
                } else {
                    group.invalid = true;
                    group.failureReason = group.failureReason || "participant";
                    addSafeError(transactionErrors, entry.section, entry.recordNumber, "existing_participant_conflict");
                }
            }

            for (const entry of pendingParticipantEntries) {
                const group = authGroups.get(entry.authCodeHash);
                if (group.invalid) {
                    addSafeError(
                        transactionErrors,
                        entry.section,
                        entry.recordNumber,
                        group.failureReason === "creator_auth"
                            ? "creator_auth_conflict"
                            : "related_participant_conflict"
                    );
                    continue;
                }
                transaction.create(entry.ref, entry.data);
                transactionResult.registeredParticipants += 1;
            }

            for (const entry of pendingAuthEntries) {
                const group = authGroups.get(entry.authCodeHash);
                if (!group.referenced || group.invalid) {
                    transactionResult.skippedCreatorAuth += 1;
                    if (group.invalid) {
                        addSafeError(transactionErrors, entry.section, entry.recordNumber, "related_participant_conflict");
                    }
                    continue;
                }
                transaction.create(entry.ref, entry.data);
                transactionResult.registeredCreatorAuth += 1;
            }

            transactionResult.errors = transactionErrors;
            transactionResult.errorCount = transactionErrors.length;
            if (transactionErrors.length) {
                transactionResult.status = "completed_with_errors";
            }
            return transactionResult;
        });
    } catch {
        return {
            ...emptyCounts(result.participantCount, result.creatorAuthCount),
            status: "failed",
            errorCount: result.participantCount + result.creatorAuthCount,
            errors: [{
                section: "file",
                recordNumber: null,
                field: null,
                code: "transaction_aborted"
            }]
        };
    }
}

module.exports = {
    MAX_TRANSACTION_RECORDS,
    registerParticipantJson
};
