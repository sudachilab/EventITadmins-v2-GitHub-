const SOURCE_PROJECT_ID = "eventit-b170f";
const MAX_FILE_SIZE = 5 * 1024 * 1024;
const MAX_DISPLAYED_ITEMS = 100;
const MAX_IMPORT_RECORDS = 400;
const PARTICIPANT_FIELDS = [
    ["creatorName", isString],
    ["name", isString],
    ["Xusername", isNullableString],
    ["age", isAge],
    ["prefecture", isNullableString],
    ["authCode", isString],
    ["message", isNullableString],
    ["privacyAgree", isBoolean],
    ["privacyAgreed", isBoolean],
    ["createdAt", isUtcTimestamp],
    ["question", isNullableString]
];
const CREATOR_AUTH_FIELDS = [
    ["authCode", isString],
    ["creatorName", isString],
    ["expiresAt", isUtcTimestamp],
    ["used", isBoolean]
];

function isObject(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isString(value) {
    return typeof value === "string";
}

function isNullableString(value) {
    return value === null || typeof value === "string";
}

function isAge(value) {
    return value === null
        || typeof value === "string"
        || (typeof value === "number" && Number.isFinite(value));
}

function isBoolean(value) {
    return typeof value === "boolean";
}

function isUtcTimestamp(value) {
    if (
        typeof value !== "string"
        || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
    ) {
        return false;
    }
    const date = new Date(value);
    return !Number.isNaN(date.getTime()) && date.toISOString() === value;
}

function isDocumentId(value) {
    return typeof value === "string"
        && value.length > 0
        && !value.includes("/")
        && new TextEncoder().encode(value).length <= 1500;
}

async function sha256(value) {
    const digest = await globalThis.crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(value)
    );
    return [...new Uint8Array(digest)]
        .map(byte => byte.toString(16).padStart(2, "0"))
        .join("");
}

function addIssue(issues, section, recordNumber, field, code) {
    issues.push({ section, recordNumber, field, code });
}

function validateFields(record, fields, section, recordNumber, issues) {
    for (const [field, isValid] of fields) {
        if (!Object.prototype.hasOwnProperty.call(record, field)) {
            addIssue(issues, section, recordNumber, field, "missing_field");
        } else if (!isValid(record[field])) {
            addIssue(issues, section, recordNumber, field, "invalid_type");
        }
    }
}

function addDocumentIdIssue(record, section, recordNumber, issues) {
    if (!Object.prototype.hasOwnProperty.call(record, "documentId")) {
        addIssue(issues, section, recordNumber, "documentId", "missing_field");
        return false;
    }
    if (!isDocumentId(record.documentId)) {
        addIssue(issues, section, recordNumber, "documentId", "invalid_document_id");
        return false;
    }
    return true;
}

function createEmptyPreview(issue) {
    return {
        totalParticipants: 0,
        validParticipants: 0,
        invalidParticipants: 0,
        creatorAuthRecords: 0,
        duplicateDocumentIds: 0,
        duplicateCreatorAuthDocumentIds: 0,
        duplicateAuthCodes: 0,
        unreferencedCreatorAuth: 0,
        targetIds: [],
        idCollisions: [],
        errors: [issue],
        existingDatabaseChecked: false
    };
}

export async function previewParticipantImport(input, now = new Date()) {
    let payload = input;
    if (typeof input === "string") {
        try {
            payload = JSON.parse(input);
        } catch {
            return createEmptyPreview({
                section: "file",
                recordNumber: null,
                field: null,
                code: "invalid_json"
            });
        }
    }
    if (!isObject(payload)) {
        return createEmptyPreview({
            section: "file",
            recordNumber: null,
            field: null,
            code: "invalid_root"
        });
    }

    const errors = [];
    if (payload.schemaVersion !== 1) {
        addIssue(errors, "file", null, "schemaVersion", "unsupported_schema_version");
    }
    if (payload.sourceProjectId !== SOURCE_PROJECT_ID) {
        addIssue(errors, "file", null, "sourceProjectId", "unexpected_source_project");
    }
    if (!isUtcTimestamp(payload.exportedAt)) {
        addIssue(errors, "file", null, "exportedAt", "invalid_type");
    }
    if (!Array.isArray(payload.participants)) {
        addIssue(errors, "file", null, "participants", "invalid_type");
    }
    if (!Array.isArray(payload.creator_auth)) {
        addIssue(errors, "file", null, "creator_auth", "invalid_type");
    }

    const participants = Array.isArray(payload.participants) ? payload.participants : [];
    const creatorAuth = Array.isArray(payload.creator_auth) ? payload.creator_auth : [];
    if (participants.length === 0) {
        addIssue(errors, "file", null, "participants", "empty_list");
    }

    const participantIds = new Map();
    const creatorAuthDocumentIds = new Map();
    const authCodes = new Map();
    const participantAuth = [];
    const targetIds = [];

    for (let index = 0; index < creatorAuth.length; index += 1) {
        const record = creatorAuth[index];
        const recordNumber = index + 1;
        if (!isObject(record)) {
            addIssue(errors, "creator_auth", recordNumber, null, "invalid_record");
            continue;
        }
        if (addDocumentIdIssue(record, "creator_auth", recordNumber, errors)) {
            const rows = creatorAuthDocumentIds.get(record.documentId) || [];
            rows.push(recordNumber);
            creatorAuthDocumentIds.set(record.documentId, rows);
        }
        validateFields(record, CREATOR_AUTH_FIELDS, "creator_auth", recordNumber, errors);

        if (isString(record.authCode)) {
            const authCodeHash = await sha256(record.authCode);
            const rows = authCodes.get(authCodeHash) || [];
            rows.push(recordNumber);
            authCodes.set(authCodeHash, rows);
        }
    }

    let duplicateCreatorAuthDocumentIds = 0;
    for (const rows of creatorAuthDocumentIds.values()) {
        if (rows.length > 1) {
            duplicateCreatorAuthDocumentIds += rows.length - 1;
            rows.forEach(recordNumber => {
                addIssue(errors, "creator_auth", recordNumber, "documentId", "duplicate_document_id");
            });
        }
    }

    let duplicateAuthCodes = 0;
    for (const rows of authCodes.values()) {
        if (rows.length > 1) {
            duplicateAuthCodes += rows.length - 1;
            rows.forEach(recordNumber => {
                addIssue(errors, "creator_auth", recordNumber, "authCode", "duplicate_auth_code");
            });
        }
    }

    const creatorsByCode = new Map();
    for (const record of creatorAuth) {
        if (isObject(record) && isString(record.authCode)) {
            const authCodeHash = await sha256(record.authCode);
            if (!creatorsByCode.has(authCodeHash)) {
                creatorsByCode.set(authCodeHash, record);
            }
        }
    }

    for (let index = 0; index < participants.length; index += 1) {
        const record = participants[index];
        const recordNumber = index + 1;
        if (!isObject(record)) {
            addIssue(errors, "participants", recordNumber, null, "invalid_record");
            continue;
        }

        if (addDocumentIdIssue(record, "participants", recordNumber, errors)) {
            const rows = participantIds.get(record.documentId) || [];
            rows.push(recordNumber);
            participantIds.set(record.documentId, rows);
            targetIds.push({
                recordNumber,
                documentId: record.documentId,
                targetId: await sha256(`participants/${record.documentId}`)
            });
        }
        validateFields(record, PARTICIPANT_FIELDS, "participants", recordNumber, errors);

        if (isString(record.authCode)) {
            participantAuth.push({
                recordNumber,
                authCodeHash: await sha256(record.authCode)
            });
        }
    }

    let duplicateDocumentIds = 0;
    for (const rows of participantIds.values()) {
        if (rows.length > 1) {
            duplicateDocumentIds += rows.length - 1;
            rows.forEach(recordNumber => {
                addIssue(errors, "participants", recordNumber, "documentId", "duplicate_document_id");
            });
        }
    }

    for (const { recordNumber, authCodeHash } of participantAuth) {
        const creator = creatorsByCode.get(authCodeHash);
        if (!creator) {
            addIssue(errors, "participants", recordNumber, "authCode", "creator_auth_not_found");
            continue;
        }
        if (isUtcTimestamp(creator.expiresAt) && new Date(creator.expiresAt) <= now) {
            addIssue(errors, "participants", recordNumber, "authCode", "creator_auth_expired");
        }
        if (creator.used !== true) {
            addIssue(errors, "participants", recordNumber, "authCode", "creator_auth_not_used");
        }
    }
    const referencedAuthCodes = new Set(participantAuth.map(record => record.authCodeHash));
    const unreferencedCreatorAuth = [...authCodes.keys()]
        .filter(authCodeHash => !referencedAuthCodes.has(authCodeHash)).length;

    const idsByHash = new Map();
    for (const entry of targetIds) {
        const entries = idsByHash.get(entry.targetId) || [];
        entries.push(entry);
        idsByHash.set(entry.targetId, entries);
    }
    const idCollisions = [...idsByHash.values()]
        .filter(entries => new Set(entries.map(entry => entry.documentId)).size > 1)
        .map(entries => ({
            recordNumbers: entries.map(entry => entry.recordNumber),
            targetId: entries[0].targetId
        }));
    if (participants.length + creatorAuth.length > MAX_IMPORT_RECORDS) {
        addIssue(errors, "file", null, null, "transaction_limit_exceeded");
    }

    const invalidParticipantRows = new Set(
        errors
            .filter(issue => issue.section === "participants" && issue.recordNumber !== null)
            .map(issue => issue.recordNumber)
    );

    return {
        totalParticipants: participants.length,
        validParticipants: participants.length - invalidParticipantRows.size,
        invalidParticipants: invalidParticipantRows.size,
        creatorAuthRecords: creatorAuth.length,
        duplicateDocumentIds,
        duplicateCreatorAuthDocumentIds,
        duplicateAuthCodes,
        unreferencedCreatorAuth,
        targetIds: targetIds.map(({ recordNumber, targetId }) => ({ recordNumber, targetId })),
        idCollisions,
        errors,
        existingDatabaseChecked: false
    };
}

async function submitParticipantImport(payload, idToken) {
    if (!["localhost", "127.0.0.1"].includes(location.hostname)) {
        throw new Error("JSON登録はローカル環境でのみ実行できます。");
    }
    const response = await fetch("http://127.0.0.1:8787/api/participants/import", {
        method: "POST",
        mode: "cors",
        credentials: "omit",
        headers: {
            Authorization: `Bearer ${idToken}`,
            "Content-Type": "application/json"
        },
        body: JSON.stringify({ payload })
    });
    let result;
    try {
        result = await response.json();
    } catch {
        const error = new Error("ローカルEmulator登録サービスから応答がありません。");
        error.registrationOutcome = "unknown";
        throw error;
    }
    if (!response.ok && !result.status) {
        const error = new Error(result.message || "Emulator登録に失敗しました。");
        error.registrationOutcome = response.status >= 500 ? "unknown" : "rejected";
        throw error;
    }
    return result;
}

export async function refreshParticipantListAfterImport(refreshParticipants) {
    if (typeof refreshParticipants !== "function") return false;
    try {
        return await refreshParticipants() === true;
    } catch {
        return false;
    }
}

function describeIssue(issue) {
    const messages = {
        invalid_json: "JSON形式が正しくありません",
        invalid_root: "トップレベルはオブジェクトである必要があります",
        unsupported_schema_version: "未対応のschemaVersionです",
        unexpected_source_project: "sourceProjectIdが対象外です",
        invalid_type: "必須項目またはデータ型を確認してください",
        invalid_document_id: "documentIdの形式を確認してください",
        missing_field: "必須項目がありません",
        invalid_record: "レコード形式を確認してください",
        empty_list: "参加者がありません",
        duplicate_document_id: "documentIdが重複しています",
        duplicate_auth_code: "creator_auth内のauthCodeが重複しています",
        creator_auth_not_found: "対応するcreator_authがありません",
        creator_auth_expired: "creator_authの有効期限が切れています",
        creator_auth_not_used: "creator_authが使用済みではありません",
        transaction_limit_exceeded: `一括登録の上限（${MAX_IMPORT_RECORDS}件）を超えています`,
        existing_participant_conflict: "同じIDの参加者文書に異なる内容があります（更新しません）",
        existing_creator_auth_conflict: "同じIDのcreator_auth文書に異なる内容があります（更新しません）",
        creator_auth_conflict: "関連するcreator_authに不整合があるため登録しません",
        related_participant_conflict: "関連する参加者文書に不整合があるため登録しません",
        transaction_aborted: "トランザクションが中断され、登録内容は確定していません",
        registration_not_started: "登録要求を開始できませんでした。Emulator接続と管理者状態を確認してください",
        registration_rejected: "登録要求が拒否されました。データ・認証・Emulator設定を確認してください",
        registration_outcome_unknown: "応答を確認できず登録件数は不明です。Emulator内を確認してください（既存文書は上書きされません）"
    };
    const position = issue.recordNumber === null
        ? issue.section
        : `${issue.section} ${issue.recordNumber}件目`;
    const field = issue.field ? ` (${issue.field})` : "";
    return `${position}${field}: ${messages[issue.code] || "データを確認してください"}`;
}

function renderImportResult(root, result) {
    root.replaceChildren();
    root.hidden = false;
    const summary = document.createElement("ul");
    const formatCount = value => Number.isInteger(value) ? `${value}件` : "未確認";
    [
        `participants 登録: ${formatCount(result.registeredParticipants)}`,
        `creator_auth 登録: ${formatCount(result.registeredCreatorAuth)}`,
        `participants スキップ: ${formatCount(result.skippedParticipants)}`,
        `creator_auth スキップ: ${formatCount(result.skippedCreatorAuth)}`,
        `エラー: ${formatCount(result.errorCount)}`,
        "既存文書は更新・削除していません"
    ].forEach(text => appendListItem(summary, text));
    root.append(summary);

    if (Array.isArray(result.errors) && result.errors.length) {
        const heading = document.createElement("h3");
        heading.textContent = "確認項目";
        root.append(heading);
        const errors = document.createElement("ul");
        result.errors.slice(0, MAX_DISPLAYED_ITEMS).forEach(issue => {
            appendListItem(errors, describeIssue(issue));
        });
        root.append(errors);
    }
}

function appendListItem(list, text) {
    const item = document.createElement("li");
    item.textContent = text;
    list.append(item);
}

function renderPreview(root, preview) {
    root.replaceChildren();
    root.hidden = false;

    const summary = document.createElement("ul");
    [
        `参加者: ${preview.totalParticipants}件（有効 ${preview.validParticipants}件／要確認 ${preview.invalidParticipants}件）`,
        `documentId重複: ${preview.duplicateDocumentIds}件`,
        `creator_auth documentId重複: ${preview.duplicateCreatorAuthDocumentIds}件`,
        `authCode重複: ${preview.duplicateAuthCodes}件`,
        `参加者から参照されないcreator_auth: ${preview.unreferencedCreatorAuth}件（登録時にスキップ）`,
        `入力内のSHA-256 ID衝突: ${preview.idCollisions.length}件`,
        "既存Firestore IDとの衝突: 未確認（Firestore照合なし）",
        "Firestore読み書き: なし"
    ].forEach(text => appendListItem(summary, text));
    root.append(summary);

    if (preview.idCollisions.length) {
        const collisionHeading = document.createElement("h3");
        collisionHeading.textContent = "入力内のID衝突";
        root.append(collisionHeading);
        const collisions = document.createElement("ul");
        preview.idCollisions.slice(0, MAX_DISPLAYED_ITEMS).forEach(collision => {
            appendListItem(
                collisions,
                `レコード ${collision.recordNumbers.join(", ")}: ${collision.targetId}`
            );
        });
        root.append(collisions);
    }

    if (preview.errors.length) {
        const errorHeading = document.createElement("h3");
        errorHeading.textContent = `確認項目: ${preview.errors.length}件`;
        root.append(errorHeading);
        const errors = document.createElement("ul");
        preview.errors.slice(0, MAX_DISPLAYED_ITEMS).forEach(issue => {
            appendListItem(errors, describeIssue(issue));
        });
        root.append(errors);
        if (preview.errors.length > MAX_DISPLAYED_ITEMS) {
            const remaining = document.createElement("p");
            remaining.textContent = `ほか${preview.errors.length - MAX_DISPLAYED_ITEMS}件`;
            root.append(remaining);
        }
    } else {
        const validNotice = document.createElement("p");
        validNotice.className = "admin-notice";
        validNotice.textContent = "JSON構造と項目を確認しました。これはプレビューのみで、取り込み・Firestore書き込みは行いません。";
        root.append(validNotice);
    }

    if (preview.targetIds.length) {
        const idHeading = document.createElement("h3");
        idHeading.textContent = "生成される同期先ID（先頭100件）";
        root.append(idHeading);
        const ids = document.createElement("ol");
        preview.targetIds.slice(0, MAX_DISPLAYED_ITEMS).forEach(entry => {
            appendListItem(ids, `レコード ${entry.recordNumber}: ${entry.targetId}`);
        });
        root.append(ids);
        if (preview.targetIds.length > MAX_DISPLAYED_ITEMS) {
            const remaining = document.createElement("p");
            remaining.textContent = `全${preview.targetIds.length}件中、先頭${MAX_DISPLAYED_ITEMS}件を表示`;
            root.append(remaining);
        }
    }
}

function initializeParticipantImportPreview() {
    const button = document.getElementById("participant-import-select");
    const registerButton = document.getElementById("participant-import-register");
    const fileInput = document.getElementById("participant-import-file");
    const status = document.getElementById("participant-import-status");
    const results = document.getElementById("participant-import-results");
    if (!button || !registerButton || !fileInput || !status || !results) {
        throw new Error("Participant JSON import controls are missing from the page.");
    }

    let currentPayload = null;
    let importing = false;

    button.addEventListener("click", () => fileInput.click());
    fileInput.addEventListener("change", async () => {
        const file = fileInput.files && fileInput.files[0];
        fileInput.value = "";
        if (!file) return;

        currentPayload = null;
        registerButton.disabled = true;
        results.replaceChildren();
        results.hidden = true;
        if (file.size > MAX_FILE_SIZE) {
            status.textContent = "JSONファイルは5MB以下にしてください。";
            return;
        }

        status.textContent = "JSONをこのブラウザー内で検証しています。";
        try {
            const text = await file.text();
            let payload;
            try {
                payload = JSON.parse(text);
            } catch {
                payload = text;
            }
            const preview = await previewParticipantImport(text);
            currentPayload = preview.errors.length ? null : payload;
            renderPreview(results, preview);
            registerButton.disabled = !currentPayload;
            status.textContent = preview.errors.length
                ? "JSONに確認項目があります。内容やauthCodeは画面に表示しません。"
                : "プレビューが完了しました。Emulator登録ボタンから新規作成できます。";
        } catch (error) {
            status.textContent = error instanceof DOMException && error.name === "NotReadableError"
                ? "ファイルを読み取れませんでした。アクセス可能なJSONファイルを選択してください。"
                : "プレビュー処理で予期しないエラーが発生しました。JSON内容はログに出力していません。";
        }
    });

    registerButton.addEventListener("click", async () => {
        if (!currentPayload || importing) return;
        importing = true;
        let requestStarted = false;
        button.disabled = true;
        registerButton.disabled = true;
        status.textContent = "Firebase Emulatorへ登録しています。";
        try {
            const { getEmulatorAdminIdToken } = await import(
                `./firebase-auth.js?emulator=${Date.now()}`
            );
            const idToken = await getEmulatorAdminIdToken();
            requestStarted = true;
            const result = await submitParticipantImport(currentPayload, idToken);
            renderImportResult(results, result);
            const completed = result.status === "completed"
                || result.status === "completed_with_errors";
            status.textContent = completed
                ? "Emulatorへの登録処理が完了しました。"
                : result.status === "rejected"
                    ? "入力データまたは重複を確認してください。登録は行われていません。"
                    : "登録に失敗しました。トランザクションは確定していません。";
            if (completed) {
                currentPayload = null;
                status.textContent = "登録は完了しました。参加者一覧を更新しています。";
                const refreshed = await refreshParticipantListAfterImport(
                    window.eventITAdminRefreshParticipants
                );
                status.textContent = refreshed
                    ? "登録と参加者一覧の更新が完了しました。"
                    : "登録は完了しましたが、参加者一覧の再取得に失敗しました。登録結果は上に表示されています。";
            }
        } catch (error) {
            const failureCode = error.registrationOutcome === "rejected"
                ? "registration_rejected"
                : error.registrationOutcome === "unknown" || requestStarted
                    ? "registration_outcome_unknown"
                    : "registration_not_started";
            const failedResult = {
                registeredParticipants: failureCode === "registration_outcome_unknown" ? null : 0,
                registeredCreatorAuth: failureCode === "registration_outcome_unknown" ? null : 0,
                skippedParticipants: failureCode === "registration_outcome_unknown" ? null : 0,
                skippedCreatorAuth: failureCode === "registration_outcome_unknown" ? null : 0,
                errorCount: 1,
                errors: [{ section: "file", recordNumber: null, field: null, code: failureCode }]
            };
            renderImportResult(results, failedResult);
            status.textContent = describeIssue(failedResult.errors[0]);
        } finally {
            importing = false;
            button.disabled = false;
            registerButton.disabled = !currentPayload;
        }
    });
}

if (typeof document !== "undefined") {
    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", initializeParticipantImportPreview, { once: true });
    } else {
        initializeParticipantImportPreview();
    }
}
