// Secret Santa Secure v2 — Cloudflare Workers + SQLite-backed Durable Object.
// Uses server-verified sessions and private gift assignments. This is intentionally
// independent from the old Firebase event; deploying it does NOT delete old data.
const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
});
const fail = (message, status = 400) => json({ error: message }, status);
const normalize = value => String(value || "").trim().replace(/\s+/g, " ");
const keyName = value => normalize(value).toLocaleLowerCase("en-US");
const hex = bytes => [...bytes].map(n => n.toString(16).padStart(2, "0")).join("");
const random = (size = 32) => hex(crypto.getRandomValues(new Uint8Array(size)));
const hash = async value => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));
const safeHeaders = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "content-security-policy": "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) {
      if (!env.ASSETS) return fail("Static assets unavailable", 503);
      const response = await env.ASSETS.fetch(request);
      const copy = new Response(response.body, response);
      Object.entries(safeHeaders).forEach(([k, v]) => copy.headers.set(k, v));
      return copy;
    }
    if (!env.SECRET_SANTA_ROOM || !env.ADMIN_PASSWORD || env.ADMIN_PASSWORD.length < 16)
      return fail("Server is not configured. Set a private ADMIN_PASSWORD of at least 16 characters.", 503);
    if (!["GET", "POST"].includes(request.method)) return fail("Method not allowed", 405);
    if (request.method === "POST" && request.headers.get("origin") !== url.origin)
      return fail("Invalid request origin", 403);
    if (Number(request.headers.get("content-length") || 0) > 50000) return fail("Payload too large", 413);
    const id = env.SECRET_SANTA_ROOM.idFromName("secure-v2-main");
    const internalHeaders = new Headers(request.headers);
    internalHeaders.set("x-client-ip", request.headers.get("CF-Connecting-IP") || "unknown");
    const forwarded = new Request(request.url, {
      method: request.method, headers: internalHeaders,
      body: request.method === "POST" ? request.body : undefined
    });
    const response = await env.SECRET_SANTA_ROOM.get(id).fetch(forwarded);
    const copy = new Response(response.body, response);
    Object.entries(safeHeaders).forEach(([k, v]) => copy.headers.set(k, v));
    copy.headers.set("cache-control", "no-store");
    return copy;
  }
};

// Prevent the final unclaimed participant from being stranded with their own name.
function wouldStrandLastParticipant(event, claimant, index) {
  const remaining = event.people.map(p => p.name).filter(name => !event.boxes.some(b => b.picker === name) && name !== claimant);
  if (remaining.length !== 1) return false;
  const left = event.boxes.filter((box, i) => !box.picker && i !== index);
  return left.length === 1 && left[0].assigned === remaining[0];
}

export class SecureSantaRoom {
  constructor(state, env) { this.ctx = state; this.env = env; }
  async session(request) {
    const token = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get("authorization") || "");
    if (!token) return null;
    const session = await this.ctx.storage.get("session:" + await hash(token[1]));
    if (!session || session.expires < Date.now()) return null;
    if (session.role === "participant") {
      const event = await this.ctx.storage.get("event");
      if (!event || session.revision !== event.revision) return null;
    }
    return session;
  }
  async issue(role, name = "", revision = "") {
    const token = random();
    await this.ctx.storage.put("session:" + await hash(token), {
      role, name, revision, expires: Date.now() + 12 * 60 * 60 * 1000
    });
    return token;
  }
  async throttle(request, type) {
    const ip = request.headers.get("x-client-ip") || "unknown";
    const key = "throttle:" + type + ":" + await hash(ip);
    const entry = await this.ctx.storage.get(key) || { count: 0, expires: 0 };
    if (entry.expires < Date.now()) { entry.count = 0; entry.expires = Date.now() + 15 * 60 * 1000; }
    entry.count += 1;
    await this.ctx.storage.put(key, entry);
    return entry.count > 10;
  }
  async body(request) {
    const raw = await request.text();
    if (raw.length > 50000) throw new Error("Request too large");
    return JSON.parse(raw || "{}");
  }
  async fetch(request) {
    try {
      const route = new URL(request.url).pathname;
      const method = request.method;
      if (route === "/api/status" && method === "GET") {
        const event = await this.ctx.storage.get("event");
        return json({ configured: !!event, name: event?.name || "",
          count: event?.people.length || 0, claimed: event?.boxes.filter(b => !!b.picker).length || 0 });
      }
      if (route === "/api/admin/login" && method === "POST") {
        if (await this.throttle(request, "admin")) return fail("Too many attempts. Try again later.", 429);
        const data = await this.body(request);
        const supplied = await hash(String(data.password || ""));
        const actual = await hash(this.env.ADMIN_PASSWORD);
        if (supplied !== actual) return fail("Incorrect password", 401);
        return json({ token: await this.issue("admin"), role: "admin" });
      }
      if (route === "/api/participant/login" && method === "POST") {
        if (await this.throttle(request, "participant")) return fail("Too many attempts. Try again later.", 429);
        const data = await this.body(request);
        const event = await this.ctx.storage.get("event");
        if (!event) return fail("No event exists yet. Contact the organizer.", 409);
        const person = event.people.find(p => keyName(p.name) === keyName(data.name));
        if (!person || await hash(normalize(data.code).toUpperCase()) !== person.codeHash)
          return fail("Invalid participant name or access code", 401);
        return json({ token: await this.issue("participant", person.name, event.revision),
          role: "participant", name: person.name });
      }
      const session = await this.session(request);
      if (route === "/api/view" && method === "GET") {
        if (!session) return fail("Please sign in", 401);
        const event = await this.ctx.storage.get("event");
        if (!event) return json({ configured: false, role: session.role });
        const admin = session.role === "admin";
        return json({
          configured: true, name: event.name, role: session.role,
          participants: admin ? event.people.map(p => p.name) : undefined,
          viewer: admin ? "ADMIN" : session.name,
          boxes: event.boxes.map((b, i) => ({
            number: i + 1, claimed: !!b.picker,
            available: !b.picker && (admin || (b.assigned !== session.name && !wouldStrandLastParticipant(event, session.name, i))),
            pickedBy: admin ? b.picker : (b.picker === session.name ? b.picker : null),
            assigned: admin ? b.assigned : (b.picker === session.name ? b.assigned : null)
          }))
        });
      }
      if (route === "/api/claim" && method === "POST") {
        if (session?.role !== "participant") return fail("Participant login required", 401);
        const body = await this.body(request);
        const number = Number(body.number);
        if (!Number.isSafeInteger(number)) return fail("Invalid box number");
        const result = await this.ctx.storage.transaction(async txn => {
          const event = await txn.get("event");
          if (!event || event.revision !== session.revision) return { error: "This event is no longer active" };
          const box = event.boxes[number - 1];
          if (!box) return { error: "Invalid box" };
          const own = event.boxes.find(b => b.picker === session.name);
          if (own) return { error: "You have already selected a box" };
          if (box.picker) return { error: "This box is already claimed" };
          if (box.assigned === session.name) return { error: "You cannot give a gift to yourself" };
          if (wouldStrandLastParticipant(event, session.name, number - 1)) return { error: "This choice would leave the final participant with their own name. Choose another box." };
          box.picker = session.name;
          await txn.put("event", event);
          return { success: true, assigned: box.assigned };
        });
        return result.error ? fail(result.error, 409) : json(result);
      }
      if (route === "/api/admin/reset" && method === "POST") {
        if (session?.role !== "admin") return fail("Admin access required", 401);
        const body = await this.body(request);
        if (body.confirm !== "RESET EVENT") return fail("Type RESET EVENT to confirm");
        const names = String(body.names || "").split(/[\r\n,]+/).map(normalize).filter(Boolean);
        if (names.length < 2 || names.length > 200) return fail("Enter 2–200 participants");
        if (new Set(names.map(keyName)).size !== names.length) return fail("Duplicate participant names");
        if (names.some(n => n.length > 80 || !/^[\p{L}\p{N} .'-]+$/u.test(n))) return fail("Unsupported participant names");
        const access = names.map(name => ({ name, code: random(12).toUpperCase() }));
        const people = await Promise.all(access.map(async p => ({ name: p.name, codeHash: await hash(p.code) })));
        const shuffled = [...names];
        for (let i = shuffled.length - 1; i > 0; i--) {
          const rnd = new Uint32Array(1);
          crypto.getRandomValues(rnd);
          const j = rnd[0] % (i + 1);
          [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
        }
        const event = {
          name: normalize(body.eventName).slice(0, 120) || "Secret Santa",
          revision: random(16), createdAt: new Date().toISOString(),
          people, boxes: shuffled.map(assigned => ({ picker: "", assigned }))
        };
        await this.ctx.storage.put("event", event);
        return json({ success: true, count: names.length, access,
          message: "New event created. Download the unique codes now; they cannot be retrieved later." });
      }
      if (route === "/api/admin/clear" && method === "POST") {
        if (session?.role !== "admin") return fail("Admin access required", 401);
        const data = await this.body(request);
        if (data.confirm !== "DELETE EVENT") return fail("Type DELETE EVENT to confirm");
        await this.ctx.storage.delete("event");
        return json({ success: true, message: "All box and participant records for this secure event were deleted." });
      }
      if (route === "/api/admin/unclaim" && method === "POST") {
        if (session?.role !== "admin") return fail("Admin access required", 401);
        const body = await this.body(request);
        const n = Number(body.number);
        if (!Number.isSafeInteger(n)) return fail("Invalid box");
        const result = await this.ctx.storage.transaction(async txn => {
          const event = await txn.get("event");
          if (!event?.boxes[n - 1]) return false;
          event.boxes[n - 1].picker = "";
          await txn.put("event", event);
          return true;
        });
        return result ? json({ success: true }) : fail("Invalid box", 400);
      }
      if (route === "/api/admin/backup" && method === "GET") {
        if (session?.role !== "admin") return fail("Admin access required", 401);
        const event = await this.ctx.storage.get("event");
        return json({ event: event ? { name: event.name, createdAt: event.createdAt,
          participants: event.people.map(p => p.name), boxes: event.boxes } : null });
      }
      if (route === "/api/logout" && method === "POST") {
        const bearer = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get("authorization") || "");
        if (bearer) await this.ctx.storage.delete("session:" + await hash(bearer[1]));
        return json({ success: true });
      }
      return fail("Not found", 404);
    } catch (error) {
      console.error("Secret Santa API failed", error);
      return fail("Request could not be processed", 400);
    }
  }
}
