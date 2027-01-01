
"use strict";

const { Timestamp } = require("firebase-admin/firestore");
const { ApiError, sha256 } = require("./domain");

const PARTICIPANT_REQUIRED = [
    "creatorName",
    "authCode"
];

const PARTICIPANT_OPTIONAL = [
    "name",
    "Xusername",
    "age",
    "prefecture",
    "message",
    "privacyAgree",
    "privacyAgreed",
    "createdAt",
    "question"
];

function isTimestamp(value) {
    return value instanceof Timestamp
        || value instanceof Date;
}

function isNonEmptyString(value) {
    return typeof value === "string"
        && value.trim().length > 0;
}

function recordKey(snapshot) {
    return sha256(snapshot.ref.path).slice(0, 16);
}

function addIssue(issues, snapshot, field, code) {
    issues.push({
        record: recordKey(snapshot),
        field,
        code
    });
}

function validateParticipant(snapshot, issues) {
    const data = snapshot.data();

    if (!data || typeof data !== "object") {
        addIssue(issues, snapshot, null, "invalid_document");
        return;
    }

    for (const field of PARTICIPANT_REQUIRED) {
        if (!isNonEmptyString(data[field])) {
            addIssue(
                issues,
                snapshot,
                field,
                "missing_or_invalid_field"
            );
        }
    }

    for (const field of PARTICIPANT_OPTIONAL) {
        const value = data[field];

        if (value === undefined || value === null) {
            continue;
        }

        if (field === "name" ||
            field === "Xusername" ||
            field === "prefecture" ||
            field === "message" ||
            field === "question") {

            if (typeof value !== "string") {
                addIssue(
                    issues,
                    snapshot,
                    field,
                    "invalid_type"
                );
            }
        }

        if (field === "age") {
            if (
                typeof value !== "string"
                && !(
                    typeof value === "number"
                    && Number.isFinite(value)
                )
            ) {
                addIssue(
                    issues,
                    snapshot,
                    field,
                    "invalid_type"
                );
            }
        }

        if (
            field === "privacyAgree"
            || field === "privacyAgreed"
        ) {
            if (typeof value !== "boolean") {
                addIssue(
                    issues,
                    snapshot,
                    field,
                    "invalid_type"
                );
            }
        }

        if (field === "createdAt" && !isTimestamp(value)) {
            addIssue(
                issues,
                snapshot,
                field,
                "invalid_type"
            );
        }
    }

    if (
        data.name !== undefined
        && data.name !== null
        && !isNonEmptyString(data.name)
    ) {
        addIssue(
            issues,
            snapshot,
            "name",
            "invalid_name"
        );
    }
}

function validateCreatorAuth(snapshot, issues, creatorByCode) {
    const data = snapshot.data();

    if (!data || typeof data !== "object") {
        addIssue(
            issues,
            snapshot,
            null,
            "invalid_document"
        );
        return;
    }

    if (!isNonEmptyString(data.authCode)) {
        addIssue(
            issues,
            snapshot,
            "authCode",
            "invalid_auth_code"
        );
    }

    if (!isTimestamp(data.expiresAt)) {
        addIssue(
            issues,
            snapshot,
            "expiresAt",
            "invalid_type"
        );
    }

    if (typeof data.used !== "boolean") {
        addIssue(
            issues,
            snapshot,
            "used",
            "invalid_type"
        );
    }

    if (
        !isNonEmptyString(data.authCode)
        || !isTimestamp(data.expiresAt)
        || typeof data.used !== "boolean"
    ) {
        return;
    }

    const key = sha256(data.authCode);

    if (creatorByCode.has(key)) {
        addIssue(
            issues,
            snapshot,
            "authCode",
            "duplicate_creator_auth_code"
        );
        return;
    }

    creatorByCode.set(key, snapshot);
}

function validateSource(participants, creatorAuth) {
    const issues = [];
    const creatorByCode = new Map();

    for (const snapshot of participants) {
        validateParticipant(snapshot, issues);
    }

    for (const snapshot of creatorAuth) {
        validateCreatorAuth(
            snapshot,
            issues,
            creatorByCode
        );
    }

    for (const snapshot of participants) {
        const data = snapshot.data();

        if (!isNonEmptyString(data?.authCode)) {
            continue;
        }

        const key = sha256(data.authCode);
        const creator = creatorByCode.get(key);

        if (!creator) {
            addIssue(
                issues,
                snapshot,
                "authCode",
                "creator_auth_not_found"
            );
            continue;
        }

        if (creator.get("used") !== true) {
            addIssue(
                issues,
                snapshot,
                "authCode",
                "creator_auth_not_used"
            );
        }

        // 使用済み認証コードについては、
        // 過去の登録を有効期限切れだけで拒否しない。
    }

    if (issues.length > 0) {
        throw new ApiError(
            422,
            "EventIT Firestoreデータに確認が必要な項目があります。",
            issues
        );
    }
}

function buildCreatorAuthWrite(snapshot, targetDb, syncedAt) {
    const data = snapshot.data();
    const authCodeHash = sha256(data.authCode);

    return {
        kind: "creator_auth",
        ref: targetDb
            .collection("creator_auth")
            .doc(authCodeHash),
        data: {
            authCodeHash,
            expiresAt: data.expiresAt,
            used: data.used,
            sourceDocumentHash: sha256(snapshot.ref.path),
            syncedAt
        }
    };
}

function buildParticipantWrite(snapshot, targetDb, syncedAt) {
    const data = snapshot.data();
    const id = sha256(snapshot.ref.path);

    return {
        kind: "participants",
        ref: targetDb
            .collection("participants")
            .doc(id),
        data: {
            sourceDocumentHash: id,
            creatorName: data.creatorName,
            name: data.name ?? data.creatorName,
            Xusername: data.Xusername ?? null,
            age: data.age ?? null,
            prefecture: data.prefecture ?? null,
            authCodeHash: sha256(data.authCode),
            message: data.message ?? null,
            privacyAgree: data.privacyAgree ?? null,
            privacyAgreed: data.privacyAgreed ?? null,
            createdAt: data.createdAt ?? null,
            question: data.question ?? null,
            syncedAt
        }
    };
}

async function syncParticipantRecords({
    participants,
    creatorAuth,
    targetDb,
    dryRun = false
}) {
    if (
        !Array.isArray(participants)
        || !Array.isArray(creatorAuth)
        || !targetDb
        || typeof targetDb.runTransaction !== "function"
    ) {
        throw new ApiError(
            400,
            "同期処理の引数が正しくありません。"
        );
    }

    validateSource(participants, creatorAuth);

    const syncedAt = Timestamp.now();
    const writes = [];

    for (const snapshot of creatorAuth) {
        writes.push(
            buildCreatorAuthWrite(
                snapshot,
                targetDb,
                syncedAt
            )
        );
    }

    for (const snapshot of participants) {
        writes.push(
            buildParticipantWrite(
                snapshot,
                targetDb,
                syncedAt
            )
        );
    }

    const counts = {
        participants_created: 0,
        participants_skipped: 0,
        participants_would_create: 0,
        creator_auth_created: 0,
        creator_auth_skipped: 0,
        creator_auth_would_create: 0
    };

    // Firestoreのトランザクション上限に余裕を持たせる。
    const BATCH_SIZE = 400;

    for (
        let offset = 0;
        offset < writes.length;
        offset += BATCH_SIZE
    ) {
        const group = writes.slice(
            offset,
            offset + BATCH_SIZE
        );

        const result = await targetDb.runTransaction(
            async transaction => {
                const snapshots = await Promise.all(
                    group.map(write =>
                        transaction.get(write.ref)
                    )
                );

                const transactionCounts = {};

                for (
                    let index = 0;
                    index < group.length;
                    index += 1
                ) {
                    const write = group[index];
                    const exists = snapshots[index].exists;

                    const outcome = dryRun
                        ? (
                            exists
                                ? "skipped"
                                : "would_create"
                        )
                        : (
                            exists
                                ? "skipped"
                                : "created"
                        );

                    const key =
                        `${write.kind}_${outcome}`;

                    transactionCounts[key] =
                        (transactionCounts[key] || 0) + 1;

                    // create()を使用することで既存データを保護。
                    if (!dryRun && !exists) {
                        transaction.create(
                            write.ref,
                            write.data
                        );
                    }
                }

                return transactionCounts;
            }
        );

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

module.exports = {
    syncParticipantRecords,
    validateSource
};