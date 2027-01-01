
"use strict";

const { initializeApp, deleteApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");
const { syncParticipantRecords } = require("../participant-sync");

const EXPECTED_REPOSITORY = "sudachilab/EventITadmins-v2-GitHub-";
const EXPECTED_SOURCE_PROJECT = "eventit-b170f";
const EXPECTED_TARGET_PROJECT = "eventitadmins-87e10";

function assertExecutionIsAuthorized({ dryRun, env = process.env }) {
    if (
        env.GITHUB_ACTIONS !== "true"
        || env.GITHUB_REPOSITORY !== EXPECTED_REPOSITORY
        || env.GITHUB_REF !== "refs/heads/main"
        || (!dryRun && env.PARTICIPANT_SYNC_ENABLED !== "true")
        || !env.GOOGLE_APPLICATION_CREDENTIALS
    ) {
        throw new Error("Execution is not authorized.");
    }

    if (
        env.EVENTIT_SOURCE_PROJECT_ID !== EXPECTED_SOURCE_PROJECT
        || env.EVENTITADMINS_PROJECT_ID !== EXPECTED_TARGET_PROJECT
    ) {
        throw new Error("Project configuration is not authorized.");
    }

    if (env.FIRESTORE_EMULATOR_HOST) {
        throw new Error("Production synchronization must not use an emulator endpoint.");
    }
}

function logSafeError(error, stage) {
    const safeName =
        typeof error?.name === "string"
            && /^[A-Za-z0-9_]+$/.test(error.name)
            ? error.name
            : "Error";

    const safeCode =
        typeof error?.code === "string"
            && /^[A-Z0-9_]+$/.test(error.code)
            ? error.code
            : "UNKNOWN";

    const safeStatusCode =
        Number.isInteger(error?.statusCode)
            ? error.statusCode
            : null;

    const safeIssues = Array.isArray(error?.issues)
        ? error.issues.slice(0, 100).map(issue => ({
            record:
                typeof issue?.record === "string"
                    && /^[a-f0-9]{16}$/.test(issue.record)
                    ? issue.record
                    : null,
            field:
                typeof issue?.field === "string"
                    && /^[A-Za-z0-9_]+$/.test(issue.field)
                    ? issue.field
                    : null,
            code:
                typeof issue?.code === "string"
                    && /^[A-Za-z0-9_]+$/.test(issue.code)
                    ? issue.code
                    : "UNKNOWN"
        }))
        : [];

    console.error(JSON.stringify({
        status: "failed",
        stage,
        error_name: safeName,
        error_code: safeCode,
        status_code: safeStatusCode,
        issues: safeIssues
    }));
}

async function main({ dryRun }) {
    let sourceApp;
    let targetApp;
    let stage = "authorization";

    try {
        assertExecutionIsAuthorized({ dryRun });

        stage = "initialize_firebase";

        sourceApp = initializeApp(
            { projectId: EXPECTED_SOURCE_PROJECT },
            "eventit-source-sync"
        );

        targetApp = initializeApp(
            { projectId: EXPECTED_TARGET_PROJECT },
            "eventitadmins-sync"
        );

        const sourceDb = getFirestore(sourceApp);
        const targetDb = getFirestore(targetApp);

        stage = "read_source_participants";

        const sourceParticipants = await sourceDb
            .collection("participants")
            .get();

        stage = "read_source_creator_auth";

        const sourceCreatorAuth = await sourceDb
            .collection("creator_auth")
            .get();

        stage = "validate_and_sync_records";

        const result = await syncParticipantRecords({
            participants: sourceParticipants.docs,
            creatorAuth: sourceCreatorAuth.docs,
            targetDb,
            dryRun
        });

        console.log(JSON.stringify({
            status: dryRun ? "dry_run" : "ok",
            participants_created: result.participants_created,
            participants_skipped: result.participants_skipped,
            participants_would_create: result.participants_would_create,
            creator_auth_created: result.creator_auth_created,
            creator_auth_skipped: result.creator_auth_skipped,
            creator_auth_would_create: result.creator_auth_would_create,
            synced_at: result.synced_at
        }));

    } catch (error) {
        logSafeError(error, stage);
        throw new Error("Participant synchronization failed.");
    } finally {
        const apps = [sourceApp, targetApp].filter(Boolean);

        await Promise.all(
            apps.map(async app => {
                try {
                    await deleteApp(app);
                } catch {
                    console.error(JSON.stringify({
                        status: "cleanup_warning",
                        stage: "delete_firebase_app"
                    }));
                }
            })
        );
    }
}

if (require.main === module) {
    const args = process.argv.slice(2);
    const dryRun = args.length === 1 && args[0] === "--dry-run";

    if (args.length > 0 && !dryRun) {
        console.error(JSON.stringify({
            status: "failed",
            stage: "argument_validation"
        }));
        process.exitCode = 1;
    } else {
        main({ dryRun }).catch(() => {
            process.exitCode = 1;
        });
    }
}

module.exports = {
    assertExecutionIsAuthorized,
    logSafeError
};