/**
 * auth-token-source.test.ts — The query-token fallback is SSE-only.
 *
 * Real middleware, real test DB, no live server. Proves:
 *  - `?token=` is rejected on a normal authenticated route.
 *  - `?token=` is still accepted by the SSE middleware (stale-client fallback).
 *  - header and cookie auth work on both.
 */
import express from "express";
import cookieParser from "cookie-parser";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "../lib/prisma";
import { signAccessToken } from "../lib/tokens";
import {
  authenticateToken,
  authenticateSseToken,
  AuthRequest,
} from "../middleware/auth";

const SUFFIX = `AUTH-SOURCE-${Date.now()}`;
const USERNAME = `${SUFFIX}-teacher`;

let app: express.Express;
let token = "";
let userId = "";

beforeAll(async () => {
  const user = await prisma.user.create({
    data: {
      username: USERNAME,
      password: "not-used-by-this-test",
      role: "TEACHER",
      status: "ACTIVE",
      firstName: "Token",
      lastName: "Source",
    },
    select: { id: true, username: true, role: true },
  });
  userId = user.id;
  token = signAccessToken({
    id: user.id,
    username: user.username,
    role: user.role,
  });

  app = express();
  app.use(cookieParser());
  app.get("/header", authenticateToken, (req: AuthRequest, res) => {
    res.json({ ok: true, id: req.user?.id });
  });
  app.get("/sse", authenticateSseToken, (req: AuthRequest, res) => {
    res.json({ ok: true, id: req.user?.id });
  });
});

afterAll(async () => {
  await prisma.user.deleteMany({ where: { username: USERNAME } });
});

describe("query-token source boundary", () => {
  it("rejects ?token= on a normal route", async () => {
    const res = await request(app).get(`/header?token=${encodeURIComponent(token)}`);
    expect(res.status).toBe(401);
  });

  it("accepts ?token= on the SSE middleware for stale clients", async () => {
    const res = await request(app).get(`/sse?token=${encodeURIComponent(token)}`);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(userId);
  });

  it("accepts the Authorization header on both", async () => {
    const header = { Authorization: `Bearer ${token}` };
    const plain = await request(app).get("/header").set(header);
    const sse = await request(app).get("/sse").set(header);
    expect(plain.status).toBe(200);
    expect(sse.status).toBe(200);
  });

  it("accepts the accessToken cookie on both", async () => {
    const cookie = `accessToken=${token}`;
    const plain = await request(app).get("/header").set("Cookie", cookie);
    const sse = await request(app).get("/sse").set("Cookie", cookie);
    expect(plain.status).toBe(200);
    expect(sse.status).toBe(200);
  });

  it("rejects an invalid query token only where the fallback is allowed", async () => {
    // The normal route ignores ?token= entirely, so it sees no credential.
    const plain = await request(app).get("/header?token=not-a-token");
    // The SSE route reads it, so it reaches the signature check.
    const sse = await request(app).get("/sse?token=not-a-token");
    expect(plain.status).toBe(401);
    expect(sse.status).toBe(403);
  });
});
