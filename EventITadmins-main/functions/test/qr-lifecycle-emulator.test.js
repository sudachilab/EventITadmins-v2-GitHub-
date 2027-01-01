"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const http = require("node:http");
const test = require("node:test");
const { Timestamp } = require("firebase-admin/firestore");

const firestoreEmulator = process.env.FIRESTORE_EMULATOR_HOST || "";
const authEmulator = process.env.FIREBASE_AUTH_EMULATOR_HOST || "";
const localEmulatorsAvailable = /^(127\.0\.0\.1|localhost):\d+$/.test(firestoreEmulator)
    && /^(127\.0\.0\.1|localhost):\d+$/.test(authEmulator);

test("QR issue, reception, attendance, and rollcall complete against local Emulators", {
    skip: !localEmulatorsAvailable
}, async t => {
    const { deleteApp, getApps } = require("firebase-admin/app");
    const { getAuth } = require("firebase-admin/auth");
    const { getFirestore } = require("firebase-admin/firestore");
    const express = require("express");
    const suffix = crypto.randomUUID();
    const email = `qr-lifecycle-${suffix}@example.test`;
    process.env.GCLOUD_PROJECT = "demo-eventitadmins";
    process.env.ADMIN_EMAILS = email;
    process.env.PUBLIC_BASE_URL = "http://127.0.0.1:5000";
    const { api } = require("../index");
    const app = express();
    app.use(express.json());
    app.use(api);
    const server = http.createServer(app);
    const adminApp = getApps().find(item => item.name === "[DEFAULT]");
    const auth = getAuth(adminApp);
    const db = getFirestore(adminApp);
    const cardId = `card-${suffix}`;
    const sessionId = `session-${suffix}`;
    const participantId = `participant-${suffix}`;
    const cardRef = db.collection("cards").doc(cardId);
    const sessionRef = db.collection("sessions").doc(sessionId);
    const participantRef = db.collection("participants").doc(participantId);
    const membershipRef = cardRef.collection("participants").doc(participantId);
    const emailPassword = `Emulator-${suffix}-only`;
    let uid;
    let idToken;
    let qrToken;

    try {
        const signUpResponse = await fetch(
            `http://${authEmulator}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake-api-key`,
            {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ email, password: emailPassword, returnSecureToken: true })
            }
        );
        assert.equal(signUpResponse.ok, true, "Auth Emulator sign-up failed");
        const signUp = await signUpResponse.json();
        uid = signUp.localId;
        await auth.updateUser(uid, { emailVerified: true });
        const signInResponse = await fetch(
            `http://${authEmulator}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key`,
            {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ email, password: emailPassword, returnSecureToken: true })
            }
        );
        assert.equal(signInResponse.ok, true, "Auth Emulator sign-in failed");
        idToken = (await signInResponse.json()).idToken;

        const now = Timestamp.now();
        const endsAt = Timestamp.fromDate(new Date(Date.now() + 60 * 60 * 1000));
        await Promise.all([
            cardRef.set({
                name: "Dummy Event",
                eventDate: null,
                status: "active",
                activeSessionId: sessionId,
                createdAt: now,
                updatedAt: now
            }),
            sessionRef.set({
                cardId,
                name: "Dummy Session",
                startsAt: now,
                endsAt,
                status: "active",
                attendanceSequence: 0,
                lastAttendanceSlotId: null,
                createdAt: now,
                updatedAt: now
            }),
            participantRef.set({
                name: "Dummy Participant",
                creatorName: "Dummy Creator"
            }),
            membershipRef.set({
                participantId,
                checkedInAt: null,
                createdAt: now,
                updatedAt: now
            })
        ]);

        await new Promise((resolve, reject) => {
            server.once("error", reject);
            server.listen(0, "127.0.0.1", resolve);
        });
        t.after(() => new Promise((resolve, reject) => {
            server.close(error => error ? reject(error) : resolve());
        }));
        const baseUrl = `http://127.0.0.1:${server.address().port}`;
        const post = async (path, body, admin = true) => {
            const response = await fetch(`${baseUrl}${path}`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    ...(admin ? { Authorization: `Bearer ${idToken}` } : {})
                },
                body: JSON.stringify(body)
            });
            return { status: response.status, body: await response.json() };
        };

        const issue = await post("/api/admin/qrs/issue", {
            card_id: cardId,
            participant_id: participantId,
            session_id: sessionId
        });
        assert.equal(issue.status, 201);
        qrToken = decodeURIComponent(new URL(issue.body.url).hash.slice("#t=".length));

        const previewReception = await post("/api/public/qr/preview", { token: qrToken }, false);
        assert.equal(previewReception.body.next_step, "reception");
        const receptionRequestId = crypto.randomUUID();
        const reception = await post("/api/public/qr/process", {
            token: qrToken,
            expected_step: "reception",
            request_id: receptionRequestId
        });
        assert.deepEqual(reception.body, { step: "reception", already_processed: false });
        assert.deepEqual((await post("/api/public/qr/process", {
            token: qrToken,
            expected_step: "reception",
            request_id: receptionRequestId
        })).body, reception.body);

        const previewAttendance = await post("/api/public/qr/preview", { token: qrToken }, false);
        assert.equal(previewAttendance.body.next_step, "attendance");
        const attendance = await post("/api/public/qr/process", {
            token: qrToken,
            expected_step: "attendance",
            request_id: crypto.randomUUID()
        });
        assert.deepEqual(attendance.body, {
            step: "attendance",
            already_processed: false,
            attendance_order: 1
        });

        const previewRollcall = await post("/api/public/qr/preview", { token: qrToken }, false);
        assert.equal(previewRollcall.body.next_step, "rollcall");
        const rollcall = await post("/api/public/qr/process", {
            token: qrToken,
            expected_step: "rollcall",
            request_id: crypto.randomUUID()
        });
        assert.deepEqual(rollcall.body, { step: "rollcall", already_processed: false });
        const completedPreview = await post("/api/public/qr/preview", { token: qrToken }, false);
        assert.equal(completedPreview.body.next_step, "complete");

        const [membership, attendanceRecord, rollcallRecord, card, session] = await Promise.all([
            membershipRef.get(),
            sessionRef.collection("attendances").doc(participantId).get(),
            sessionRef.collection("rollcalls").doc(participantId).get(),
            cardRef.get(),
            sessionRef.get()
        ]);
        assert.equal(membership.get("checkedInAt") instanceof Timestamp, true);
        assert.equal(attendanceRecord.get("attendanceOrder"), 1);
        assert.equal(rollcallRecord.exists, true);
        assert.equal(card.get("activeSessionId"), sessionId);
        assert.equal(session.get("attendanceSequence"), 1);
    } finally {
        if (qrToken) {
            const qrRef = db.collection("qrs").doc(
                require("../domain").sha256(`${cardId}:${sessionId}:${participantId}`)
            );
            const qrSnapshot = await qrRef.get();
            const tokenHash = qrSnapshot.exists ? qrSnapshot.get("tokenHash") : null;
            await qrRef.delete();
            if (tokenHash) await db.collection("qrTokens").doc(tokenHash).delete();
        }
        await Promise.all([
            db.recursiveDelete(cardRef),
            db.recursiveDelete(sessionRef),
            participantRef.delete()
        ]);
        if (uid) await auth.deleteUser(uid);
        await deleteApp(adminApp);
    }
});
