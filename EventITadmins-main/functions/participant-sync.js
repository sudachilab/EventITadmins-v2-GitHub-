"use strict";

const { Timestamp } = require("firebase-admin/firestore");
const { ApiError, sha256 } = require("./domain");

function validateSource(participants, creatorAuth) {
    const issues = [];
    const recordKey = record => sha256(record.ref.path).slice(0, 16);
    const participantRequired = ["creatorName", "authCode", "name"];
    const participantOptional = [
        "Xusername", "age", "prefecture", "message", "privacyAgree",
        "privacyAgreed", "createdAt", "question"
    ];

    for (const snapshot of participants) {
        const data = snapshot.data();
        for (const field of [...participantRequired, ...participantOptional]) {
            if (!(field in data)) {
                if (participantRequired.includes(field)) {
                    issues.push({ record: recordKey(snapshot), field, code: "missing_field" });
                }
                continue;
            }
            const value = data[field];
            if ((value === null || value === undefined) && participantOptional.includes(field)) {
                continue;
            }
            if (["creatorName", "authCode", "name"].includes(field) && typeof value !== "string") {
                issues.push({ record: recordKey(snapshot), field, code: "invalid_type" });
            }
            if (field === "createdAt" && !(value instanceof Timestamp)) {
                issues.push({ record: recordKey(snapshot), field, code: "invalid_type" });
            }
            if (["privacyAgree", "privacyAgreed"].includes(field) && typeof value !== "boolean") {
                issues.push({ record: recordKey(snapshot), field, code: "invalid_type" });
            }
            if (["Xusername", "prefecture", "message", "question"].includes(field)
                && typeof value !== "string") {
                issues.push({ record: recordKey(snapshot), field, code: "invalid_type" });
            }
            if (field === "age"
                && typeof value !== "string"
                && !(typeof value === "number" && Number.isFinite(value))) {
                issues.push({ record: recordKey(snapshot), field, code: "invalid_type" });
            }
        }
    }

    const creatorByCode = new Map();
    for (const snapshot of creatorAuth) {
        const data = snapshot.data();
        const code = data.authCode;
        if (
            typeof code !== "string"
            || typeof data.creatorName !== "string"
            || !(data.expiresAt instanceof Timestamp)
            || typeof data.used !== "boolean"
        ) {
            issues.push({ record: recordKey(snapshot), field: null, code: "invalid_creator_auth_record" });
            continue;
        }
        const key = sha256(code);
        if (creatorByCode.has(key)) {
            issues.push({ record: recordKey(snapshot), field: "authCode", code: "duplicate_creator_auth_code" });
        } else {
            creatorByCode.set(key, snapshot);
        }
    }

    for (const snapshot of participants) {
        const data = snapshot.data();
        const key = typeof data.authCode === "string" ? sha256(data.authCode) : "";
        const matches = creatorByCode.has(key) ? [creatorByCode.get(key)] : [];
        if (!matches.length) {
            issues.push({ record: recordKey(snapshot), field: "authCode", code: "creator_auth_not_found" });
            continue;
        }
        if (matches[0].get("expiresAt").toDate() <= new Date()) {
            issues.push({ record: recordKey(snapshot), field: "expiresAt", code: "creator_auth_expired" });
        }
        if (matches[0].get("used") !== true) {
            issues.push({ record: recordKey(snapshot), field: "authCode", code: "creator_auth_not_used" });
        }
    }

    if (issues.length) {
        throw new ApiError(422, "EventIT Firestoreデータに確認が必要な項目があります。", issues);
    }
}

async function syncParticipantRecords({ participants, creatorAuth, targetDb, dryRun = false }) {
    validateSource(participants, creatorAuth);
    const syncedAt = Timestamp.now();
    const writes = [];

    for (const snapshot of creatorAuth) {
        const data = snapshot.data();
        const authCodeHash = sha256(data.authCode);
        writes.push({
            kind: "creator_auth",
            ref: targetDb.collection("creator_auth").doc(authCodeHash),
            data: {
                authCodeHash,
                creatorName: data.creatorName,
                expiresAt: data.expiresAt,
                used: data.used,
                sourceDocumentHash: sha256(snapshot.ref.path),
                syncedAt
            }
        });
    }
    for (const snapshot of participants) {
        const data = snapshot.data();
        const id = sha256(snapshot.ref.path);
        writes.push({
            kind: "participants",
            ref: targetDb.collection("participants").doc(id),
            data: {
                sourceDocumentHash: id,
                creatorName: data.creatorName,
                Xusername: data.Xusername ?? null,
                age: data.age ?? null,
                prefecture: data.prefecture ?? null,
                authCodeHash: sha256(data.authCode),
                message: data.message ?? null,
                privacyAgree: data.privacyAgree ?? null,
                privacyAgreed: data.privacyAgreed ?? null,
                createdAt: data.createdAt ?? null,
                name: data.name,
                question: data.question ?? null,
                syncedAt
            }
        });
    }

    const counts = {
        participants_created: 0,
        participants_skipped: 0,
        participants_would_create: 0,
        creator_auth_created: 0,
        creator_auth_skipped: 0,
        creator_auth_would_create: 0
    };
    for (let offset = 0; offset < writes.length; offset += 400) {
        const group = writes.slice(offset, offset + 400);
        const result = await targetDb.runTransaction(async transaction => {
            const snapshots = await Promise.all(group.map(write => transaction.get(write.ref)));
            const transactionCounts = {};
            for (let index = 0; index < group.length; index += 1) {
                const write = group[index];
                const exists = snapshots[index].exists;
                const outcome = dryRun
                    ? (exists ? "skipped" : "would_create")
                    : (exists ? "skipped" : "created");
                const key = `${write.kind}_${outcome}`;
                transactionCounts[key] = (transactionCounts[key] || 0) + 1;
                if (!dryRun && !exists) {
                    transaction.create(write.ref, write.data);
                }
            }
            return transactionCounts;
        });
        for (const [key, value] of Object.entries(result)) {
            counts[key] += value;
        }
    }
    return {
        ...counts,
        dry_run: dryRun,
        synced_at: syncedAt.toDate().toISOString()
    };
}

module.exports = { syncParticipantRecords, validateSource };
