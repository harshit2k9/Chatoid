import { ChatRoom } from "./chat-room.js";

const encoder = new TextEncoder();
const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers }
  });
const fail = (message, status = 400) => json({ error: message }, status);
const id = () => crypto.randomUUID();
const b64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
const unb64 = value => Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
const cookie = (request, name) => (request.headers.get("Cookie") || "").split(";").map(x => x.trim()).find(x => x.startsWith(name + "="))?.slice(name.length + 1);
const sessionCookie = (token, maxAge = 604800) =>
  `chatoid_session=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAge}`;

async function sign(payload, secret) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const data = b64(encoder.encode(JSON.stringify(payload)));
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(data));
  return data + "." + b64(signature);
}
async function verify(token, secret) {
  if (!token || !secret) return null;
  const [data, signature] = token.split(".");
  if (!data || !signature) return null;
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const valid = await crypto.subtle.verify("HMAC", key, unb64(signature), encoder.encode(data));
  if (!valid) return null;
  try {
    const payload = JSON.parse(new TextDecoder().decode(unb64(data)));
    return payload.exp > Date.now() / 1000 ? payload : null;
  } catch { return null; }
}
async function passwordHash(password, salt) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: unb64(salt), iterations: 100000, hash: "SHA-256" }, key, 256
  );
  return b64(bits);
}
async function body(request) {
  try { return await request.json(); } catch { return null; }
}
async function currentUser(request, env) {
  const payload = await verify(cookie(request, "chatoid_session"), env.JWT_SECRET);
  if (!payload?.sub) return null;
  return env.DB.prepare("SELECT id, username, display_name, about, created_at FROM users WHERE id = ?")
    .bind(payload.sub).first();
}
async function member(env, conversationId, userId) {
  return !!(await env.DB.prepare("SELECT 1 FROM members WHERE conversation_id = ? AND user_id = ?")
    .bind(conversationId, userId).first());
}
async function roomBroadcast(env, conversationId, payload) {
  const stub = env.CHAT_ROOMS.get(env.CHAT_ROOMS.idFromName(conversationId));
  await stub.fetch("https://room/broadcast", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload)
  });
}
function usernameValid(value) {
  return typeof value === "string" && /^[a-zA-Z0-9_]{3,24}$/.test(value);
}

async function api(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;

  if (path === "/api/health") return json({ ok: true, service: "chatoid-api" });

  if (path === "/api/auth/register" && method === "POST") {
    if (!env.JWT_SECRET || String(env.JWT_SECRET).length < 32) {
      console.error("Registration blocked: JWT_SECRET is missing or shorter than 32 characters.");
      return fail("Authentication is not configured correctly on the server. Please try again later.", 503);
    }
    let stage = "request_validation";
    try {
      const data = await body(request);
      if (!data) return fail("Invalid request body.");
      const username = String(data.username || "").trim().toLowerCase();
      const displayName = String(data.displayName || "").trim();
      const password = String(data.password || "");
      if (!usernameValid(username)) return fail("Username must be 3–24 characters: letters, numbers or underscores.");
      if (displayName.length < 2 || displayName.length > 40) return fail("Display name must be 2–40 characters.");
      if (password.length < 8 || password.length > 128) return fail("Password must be 8–128 characters.");

      stage = "password_hash";
      const salt = b64(crypto.getRandomValues(new Uint8Array(16)));
      const hash = await passwordHash(password, salt);
      const userId = id();

      stage = "database_insert";
      try {
        await env.DB.prepare("INSERT INTO users (id, username, display_name, password_hash, password_salt) VALUES (?, ?, ?, ?, ?)")
          .bind(userId, username, displayName, hash, salt).run();
      } catch (error) {
        console.error("Chatoid registration database insert failed:", error);
        const message = String(error?.message || "");
        if (/unique constraint failed: users\\.username/i.test(message) || /constraint failed.*users\\.username/i.test(message)) {
          return fail("That username is already taken.", 409);
        }
        return fail("Could not create your account because of a database error. Please try again later.", 500);
      }

      stage = "session_signing";
      const token = await sign({ sub: userId, exp: Math.floor(Date.now() / 1000) + 604800 }, env.JWT_SECRET);
      return json({ user: { id: userId, username, display_name: displayName, about: "" } }, 201, { "set-cookie": sessionCookie(token) });
    } catch (error) {
      console.error("Chatoid registration failed at stage " + stage + ":", error);
      const detail = String(error?.name || "Error") + ": " + String(error?.message || "Unknown failure").slice(0, 220);
      return fail("Registration failed during " + stage + " (" + detail + ").", 500);
    }
  }

  if (path === "/api/auth/login" && method === "POST") {
    if (!env.JWT_SECRET || String(env.JWT_SECRET).length < 32) {
      console.error("Login blocked: JWT_SECRET is missing or shorter than 32 characters.");
      return fail("Authentication is not configured correctly on the server. Please try again later.", 503);
    }
    const data = await body(request);
    if (!data) return fail("Invalid request body.");
    const username = String(data.username || "").trim().toLowerCase();
    const password = String(data.password || "");
    const user = await env.DB.prepare("SELECT id, username, display_name, about, password_hash, password_salt FROM users WHERE username = ? COLLATE NOCASE")
      .bind(username).first();
    if (!user || await passwordHash(password, user.password_salt) !== user.password_hash) return fail("Incorrect username or password.", 401);
    const token = await sign({ sub: user.id, exp: Math.floor(Date.now() / 1000) + 604800 }, env.JWT_SECRET);
    return json({ user: { id: user.id, username: user.username, display_name: user.display_name, about: user.about } }, 200, { "set-cookie": sessionCookie(token) });
  }

  if (path === "/api/auth/logout" && method === "POST") {
    return json({ ok: true }, 200, { "set-cookie": sessionCookie("", 0) });
  }

  const user = await currentUser(request, env);
  if (!user) return fail("Please sign in to continue.", 401);

  if (path === "/api/me" && method === "GET") return json({ user });

  if (path === "/api/me" && method === "PATCH") {
    const data = await body(request);
    const displayName = String(data?.displayName || "").trim();
    const about = String(data?.about || "").trim();
    if (displayName.length < 2 || displayName.length > 40 || about.length > 120) return fail("Check your profile details.");
    await env.DB.prepare("UPDATE users SET display_name = ?, about = ? WHERE id = ?").bind(displayName, about, user.id).run();
    return json({ user: { ...user, display_name: displayName, about } });
  }

  if (path === "/api/users" && method === "GET") {
    const q = (url.searchParams.get("q") || "").trim().slice(0, 32);
    if (q.length < 2) return json({ users: [] });
    const result = await env.DB.prepare(
      "SELECT id, username, display_name, about FROM users WHERE id != ? AND (username LIKE ? OR display_name LIKE ?) ORDER BY display_name LIMIT 20"
    ).bind(user.id, `%${q}%`, `%${q}%`).all();
    return json({ users: result.results || [] });
  }

  if (path === "/api/conversations" && method === "GET") {
    const result = await env.DB.prepare(`
      SELECT c.id, c.type, c.title, c.description, c.disappearing_seconds, c.created_at, c.updated_at,
        COALESCE((SELECT archived FROM conversation_settings cs WHERE cs.conversation_id=c.id AND cs.user_id=?),0) AS archived,
        (SELECT muted_until FROM conversation_settings cs WHERE cs.conversation_id=c.id AND cs.user_id=?) AS muted_until,
        (SELECT u.display_name FROM members m JOIN users u ON u.id=m.user_id
          WHERE m.conversation_id=c.id AND m.user_id != ? LIMIT 1) AS other_name,
        (SELECT u.username FROM members m JOIN users u ON u.id=m.user_id
          WHERE m.conversation_id=c.id AND m.user_id != ? LIMIT 1) AS other_username,
        (SELECT u.id FROM members m JOIN users u ON u.id=m.user_id
          WHERE m.conversation_id=c.id AND m.user_id != ? LIMIT 1) AS other_user_id,
        (SELECT body FROM messages WHERE conversation_id=c.id ORDER BY created_at DESC LIMIT 1) AS last_message,
        (SELECT created_at FROM messages WHERE conversation_id=c.id ORDER BY created_at DESC LIMIT 1) AS last_message_at,
        (SELECT COUNT(*) FROM members WHERE conversation_id=c.id) AS member_count,
        (SELECT COUNT(*) FROM messages msg WHERE msg.conversation_id=c.id AND msg.sender_id!=? AND msg.created_at>COALESCE((SELECT last_read_at FROM members WHERE conversation_id=c.id AND user_id=?),'1970-01-01T00:00:00Z')) AS unread_count
      FROM conversations c JOIN members mine ON mine.conversation_id=c.id
      WHERE mine.user_id=? ORDER BY COALESCE(last_message_at,c.updated_at) DESC
    `).bind(user.id, user.id, user.id, user.id, user.id, user.id, user.id, user.id).all();
    return json({ conversations: result.results || [] });
  }

  if (path === "/api/conversations" && method === "POST") {
    const data = await body(request);
    if (!data) return fail("Invalid request body.");
    if (data.type === "group") {
      const title = String(data.title || "").trim();
      const members = [...new Set([user.id, ...(Array.isArray(data.memberIds) ? data.memberIds : [])])].slice(0, 50);
      if (title.length < 2 || title.length > 60 || members.length < 2) return fail("Add a group name and at least one other member.");
      const placeholders = members.map(() => "?").join(",");
      const found = await env.DB.prepare(`SELECT COUNT(*) AS n FROM users WHERE id IN (${placeholders})`).bind(...members).first();
      if (found.n !== members.length) return fail("One or more selected members could not be found.");
      const conversationId = id();
      const statements = [
        env.DB.prepare("INSERT INTO conversations (id,type,title,created_by) VALUES (?, 'group', ?, ?)").bind(conversationId, title, user.id),
        ...members.map((memberId, index) => env.DB.prepare("INSERT INTO members (conversation_id,user_id,role) VALUES (?,?,?)")
          .bind(conversationId, memberId, index === 0 ? "owner" : "member"))
      ];
      await env.DB.batch(statements);
      return json({ id: conversationId }, 201);
    }
    const otherId = String(data.otherUserId || "");
    if (!otherId || otherId === user.id || !(await env.DB.prepare("SELECT id FROM users WHERE id=?").bind(otherId).first())) return fail("Choose a valid person.");
    const directKey = [user.id, otherId].sort().join(":");
    const conversationId = id();
    await env.DB.prepare("INSERT INTO conversations (id,type,created_by,direct_key) VALUES (?,'direct',?,?) ON CONFLICT(direct_key) DO NOTHING")
      .bind(conversationId, user.id, directKey).run();
    const existing = await env.DB.prepare("SELECT id FROM conversations WHERE direct_key=?").bind(directKey).first();
    const actualId = existing.id;
    await env.DB.batch([
      env.DB.prepare("INSERT OR IGNORE INTO members (conversation_id,user_id,role) VALUES (?,?, 'owner')").bind(actualId, user.id),
      env.DB.prepare("INSERT OR IGNORE INTO members (conversation_id,user_id,role) VALUES (?,?, 'member')").bind(actualId, otherId)
    ]);
    return json({ id: actualId }, 201);
  }

  const readMatch = path.match(/^\/api\/conversations\/([^/]+)\/messages$/);
  if (readMatch && method === "GET") {
    const conversationId = readMatch[1];
    if (!(await member(env, conversationId, user.id))) return fail("Conversation not found.", 404);
    const before = url.searchParams.get("before");
    const limit = Math.min(Math.max(Number(url.searchParams.get("limit") || 60), 1), 100);
    const select = `SELECT m.id,m.body,m.created_at,m.sender_id,m.reply_to_id,m.edited_at,m.is_forwarded,u.username,u.display_name,
      r.body AS reply_body, ru.display_name AS reply_sender,
      (SELECT group_concat(emoji || ':' || n, '|') FROM (SELECT emoji,COUNT(*) AS n FROM message_reactions WHERE message_id=m.id GROUP BY emoji)) AS reaction_summary,
      (SELECT COUNT(*) FROM members other WHERE other.conversation_id=m.conversation_id AND other.user_id != m.sender_id AND other.last_read_at >= m.created_at) AS read_count,
      (SELECT COUNT(*) FROM members other WHERE other.conversation_id=m.conversation_id AND other.user_id != m.sender_id) AS recipient_count,
      EXISTS(SELECT 1 FROM starred_messages sm WHERE sm.message_id=m.id AND sm.user_id=?) AS is_starred,m.poll_id,EXISTS(SELECT 1 FROM polls p WHERE p.id=m.poll_id) AS is_poll
      FROM messages m JOIN users u ON u.id=m.sender_id LEFT JOIN messages r ON r.id=m.reply_to_id LEFT JOIN users ru ON ru.id=r.sender_id WHERE m.conversation_id=? AND (m.expires_at IS NULL OR m.expires_at > ?)`;
    const now = new Date().toISOString();
    await env.DB.prepare("DELETE FROM messages WHERE conversation_id=? AND expires_at IS NOT NULL AND expires_at<=?").bind(conversationId,now).run();
    const result = before
      ? await env.DB.prepare(select + " AND m.created_at < ? ORDER BY m.created_at DESC LIMIT ?").bind(user.id, conversationId, now, before, limit).all()
      : await env.DB.prepare(select + " ORDER BY m.created_at DESC LIMIT ?").bind(user.id, conversationId, now, limit).all();
    const messages=(result.results||[]).reverse();
    for(const item of messages){const files=await env.DB.prepare("SELECT id,filename,content_type,size_bytes FROM attachments WHERE message_id=?").bind(item.id).all();item.attachments=(files.results||[]).map(file=>({...file,url:"/api/attachments/"+file.id}));}
    return json({ messages });
  }

  const sendMatch = path.match(/^\/api\/conversations\/([^/]+)\/messages$/);
  if (sendMatch && method === "POST") {
    const conversationId = sendMatch[1];
    if (!(await member(env, conversationId, user.id))) return fail("Conversation not found.", 404);
    const data = await body(request);
    const text = String(data?.body || "").trim();
    if (!text || text.length > 10000) return fail("Messages must contain 1–10,000 characters.");
    const replyToId = data?.replyToId ? String(data.replyToId) : null;
    const expiry=await env.DB.prepare("SELECT disappearing_seconds FROM conversations WHERE id=?").bind(conversationId).first();
    const expiresAt=expiry?.disappearing_seconds?new Date(Date.now()+Number(expiry.disappearing_seconds)*1000).toISOString():null;
    let parent = null;
    if (replyToId) {
      parent = await env.DB.prepare("SELECT m.id,m.body,u.display_name FROM messages m JOIN users u ON u.id=m.sender_id WHERE m.id=? AND m.conversation_id=?").bind(replyToId,conversationId).first();
      if (!parent) return fail("The message you're replying to no longer exists.",404);
    }
    const message = { id: id(), conversation_id: conversationId, sender_id: user.id, body: text, created_at: new Date().toISOString(), username: user.username, display_name: user.display_name, reply_to_id: replyToId, expires_at: expiresAt, reply_body: parent?.body || null, reply_sender: parent?.display_name || null };
    await env.DB.prepare("INSERT INTO messages (id,conversation_id,sender_id,body,created_at,reply_to_id,expires_at) VALUES (?,?,?,?,?,?,?)")
      .bind(message.id, conversationId, user.id, text, message.created_at, replyToId, expiresAt).run();
    await env.DB.prepare("UPDATE conversations SET updated_at=? WHERE id=?").bind(message.created_at, conversationId).run();
    const recipients=await env.DB.prepare("SELECT user_id FROM members WHERE conversation_id=? AND user_id!=?").bind(conversationId,user.id).all();
    if(recipients.results?.length)await env.DB.batch(recipients.results.map(row=>env.DB.prepare("INSERT INTO notifications(id,user_id,conversation_id,actor_id,kind,payload) VALUES(?,?,?,?,?,?)").bind(id(),row.user_id,conversationId,user.id,"message",JSON.stringify({messageId:message.id,preview:text.slice(0,120)}))));
    await roomBroadcast(env, conversationId, { type: "message", message });
    return json({ message }, 201);
  }

  const pollsRoute=path.match(/^\/api\/conversations\/([^/]+)\/polls$/);
  if(pollsRoute&&method==="POST"){
    const cid=pollsRoute[1];if(!(await member(env,cid,user.id)))return fail("Conversation not found.",404);
    const data=await body(request),question=String(data?.question||"").trim(),options=Array.isArray(data?.options)?data.options.map(x=>String(x).trim()).filter(Boolean):[];
    if(question.length<1||question.length>300||options.length<2||options.length>10||options.some(x=>x.length>100)||new Set(options.map(x=>x.toLowerCase())).size!==options.length)return fail("Polls need a question and 2–10 unique options (100 characters each).");
    const pollId=id(),messageId=id(),createdAt=new Date().toISOString(),expiry=await env.DB.prepare("SELECT disappearing_seconds FROM conversations WHERE id=?").bind(cid).first(),expires=expiry?.disappearing_seconds?new Date(Date.now()+Number(expiry.disappearing_seconds)*1000).toISOString():null;
    const msg={id:messageId,conversation_id:cid,sender_id:user.id,body:question,created_at:createdAt,username:user.username,display_name:user.display_name,poll_id:pollId,is_poll:true};
    await env.DB.batch([env.DB.prepare("INSERT INTO messages(id,conversation_id,sender_id,body,created_at,expires_at,poll_id) VALUES(?,?,?,?,?,?,?)").bind(messageId,cid,user.id,question,createdAt,expires,pollId),env.DB.prepare("INSERT INTO polls(id,conversation_id,message_id,question,multiple_choice,created_by) VALUES(?,?,?,?,?,?)").bind(pollId,cid,messageId,question,data.multipleChoice?1:0,user.id),...options.map((v,i)=>env.DB.prepare("INSERT INTO poll_options(id,poll_id,option_text,position) VALUES(?,?,?,?)").bind(id(),pollId,v,i))]);
    await env.DB.prepare("UPDATE conversations SET updated_at=? WHERE id=?").bind(createdAt,cid).run();
    await roomBroadcast(env,cid,{type:"message",message:msg});return json({message:msg,pollId},201);
  }
  const voteRoute=path.match(/^\/api\/polls\/([^/]+)\/votes$/);
  if(voteRoute&&method==="GET"){
    const poll=await env.DB.prepare("SELECT id,conversation_id,question,multiple_choice,created_by FROM polls WHERE id=?").bind(voteRoute[1]).first();
    if(!poll||!(await member(env,poll.conversation_id,user.id)))return fail("Poll not found.",404);
    const options=await env.DB.prepare("SELECT o.id,o.option_text,o.position,COUNT(v.user_id) AS votes,EXISTS(SELECT 1 FROM poll_votes mine WHERE mine.option_id=o.id AND mine.user_id=?) AS selected FROM poll_options o LEFT JOIN poll_votes v ON v.option_id=o.id WHERE o.poll_id=? GROUP BY o.id ORDER BY o.position").bind(user.id,poll.id).all();
    const total=await env.DB.prepare("SELECT COUNT(DISTINCT user_id) AS n FROM poll_votes WHERE poll_id=?").bind(poll.id).first();return json({poll,options:options.results||[],total:total.n||0});
  }
  if(voteRoute&&method==="POST"){
    const poll=await env.DB.prepare("SELECT id,conversation_id,multiple_choice FROM polls WHERE id=?").bind(voteRoute[1]).first();
    if(!poll||!(await member(env,poll.conversation_id,user.id)))return fail("Poll not found.",404);
    const data=await body(request),ids=[...new Set((Array.isArray(data?.optionIds)?data.optionIds:[]).map(String))];
    if(!ids.length||ids.length>(poll.multiple_choice?10:1))return fail("Choose a valid number of options.");
    const placeholders=ids.map(()=>"?").join(","),valid=await env.DB.prepare("SELECT COUNT(*) AS n FROM poll_options WHERE poll_id=? AND id IN ("+placeholders+")").bind(poll.id,...ids).first();
    if(valid.n!==ids.length)return fail("Invalid poll option.");
    await env.DB.prepare("DELETE FROM poll_votes WHERE poll_id=? AND user_id=?").bind(poll.id,user.id).run();
    await env.DB.batch(ids.map(optionId=>env.DB.prepare("INSERT INTO poll_votes(poll_id,option_id,user_id) VALUES(?,?,?)").bind(poll.id,optionId,user.id)));
    await roomBroadcast(env,poll.conversation_id,{type:"poll_updated",pollId:poll.id});return json({ok:true});
  }
  const pushRoute=path==="/api/push/subscriptions";
  if(pushRoute&&method==="POST"){
    const data=await body(request),sub=data?.subscription;
    if(!sub?.endpoint||!sub?.keys?.p256dh||!sub?.keys?.auth||String(sub.endpoint).length>2048)return fail("Invalid push subscription.");
    await env.DB.prepare("INSERT INTO push_subscriptions(id,user_id,endpoint,p256dh,auth) VALUES(?,?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET user_id=excluded.user_id,p256dh=excluded.p256dh,auth=excluded.auth").bind(id(),user.id,sub.endpoint,sub.keys.p256dh,sub.keys.auth).run();return json({ok:true});
  }
  if(pushRoute&&method==="DELETE"){const data=await body(request);if(data?.endpoint)await env.DB.prepare("DELETE FROM push_subscriptions WHERE user_id=? AND endpoint=?").bind(user.id,String(data.endpoint)).run();return json({ok:true});}

  const messageAction = path.match(/^\/api\/messages\/([^/]+)$/);
  if (messageAction && method === "PATCH") {
    const messageId=messageAction[1],data=await body(request),text=String(data?.body||"").trim();
    if(!text||text.length>10000)return fail("Messages must contain 1–10,000 characters.");
    const message=await env.DB.prepare("SELECT id,conversation_id,sender_id,created_at,reply_to_id,is_forwarded FROM messages WHERE id=?").bind(messageId).first();
    if(!message||message.sender_id!==user.id||!(await member(env,message.conversation_id,user.id)))return fail("Message not found or cannot be edited.",404);
    const editedAt=new Date().toISOString();
    await env.DB.prepare("UPDATE messages SET body=?,edited_at=? WHERE id=?").bind(text,editedAt,messageId).run();
    const updated={...message,body:text,edited_at:editedAt,sender_id:user.id,username:user.username,display_name:user.display_name};
    await roomBroadcast(env,message.conversation_id,{type:"message_updated",message:updated});
    return json({message:updated});
  }
  if (messageAction && method === "DELETE") {
    const messageId=messageAction[1],message=await env.DB.prepare("SELECT id,conversation_id,sender_id FROM messages WHERE id=?").bind(messageId).first();
    if(!message||message.sender_id!==user.id||!(await member(env,message.conversation_id,user.id)))return fail("Message not found or cannot be deleted.",404);
    await env.DB.prepare("DELETE FROM messages WHERE id=?").bind(messageId).run();
    await roomBroadcast(env,message.conversation_id,{type:"message_deleted",messageId,conversationId:message.conversation_id});
    return json({ok:true});
  }
  const reactionMatch=path.match(/^\/api\/messages\/([^/]+)\/reactions$/);
  if(reactionMatch&&method==="POST"){
    const messageId=reactionMatch[1],data=await body(request),emoji=String(data?.emoji||"");
    if(!["👍","❤️","😂","😮","😢","🔥"].includes(emoji))return fail("Unsupported reaction.");
    const message=await env.DB.prepare("SELECT id,conversation_id FROM messages WHERE id=?").bind(messageId).first();
    if(!message||!(await member(env,message.conversation_id,user.id)))return fail("Message not found.",404);
    const exists=await env.DB.prepare("SELECT 1 FROM message_reactions WHERE message_id=? AND user_id=? AND emoji=?").bind(messageId,user.id,emoji).first();
    if(exists)await env.DB.prepare("DELETE FROM message_reactions WHERE message_id=? AND user_id=? AND emoji=?").bind(messageId,user.id,emoji).run();
    else await env.DB.prepare("INSERT INTO message_reactions(message_id,user_id,emoji) VALUES(?,?,?)").bind(messageId,user.id,emoji).run();
    const rows=await env.DB.prepare("SELECT emoji,COUNT(*) AS count FROM message_reactions WHERE message_id=? GROUP BY emoji").bind(messageId).all();
    await roomBroadcast(env,message.conversation_id,{type:"reactions_updated",messageId,reactions:rows.results||[]});
    return json({reactions:rows.results||[]});
  }
  if(path==="/api/messages/forward"&&method==="POST"){
    const data=await body(request),messageId=String(data?.messageId||""),targetId=String(data?.conversationId||"");
    if(!messageId||!targetId)return fail("Choose a message and destination chat.");
    if(!(await member(env,targetId,user.id)))return fail("You are no longer a member of the destination conversation.",404);
    const source=await env.DB.prepare("SELECT id,body,conversation_id FROM messages WHERE id=?").bind(messageId).first();
    if(!source)return fail("The original message could not be found.",404);
    if(!(await member(env,source.conversation_id,user.id)))return fail("You cannot forward a message from a chat you no longer belong to.",403);
    const createdAt=new Date().toISOString(),newId=id();
    try{
      await env.DB.prepare("INSERT INTO messages(id,conversation_id,sender_id,body,created_at,is_forwarded) VALUES(?,?,?,?,?,1)").bind(newId,targetId,user.id,source.body,createdAt).run();
      await env.DB.prepare("UPDATE conversations SET updated_at=? WHERE id=?").bind(createdAt,targetId).run();
    }catch(error){
      console.error("Chatoid forwarding failed:",error);
      if(/no such column: is_forwarded/i.test(String(error?.message||"")))return fail("Database update required: apply migration 0002_message_features.sql before forwarding.",503);
      return fail("The message could not be forwarded. Please try again.",500);
    }
    const targetExpiry=await env.DB.prepare("SELECT disappearing_seconds FROM conversations WHERE id=?").bind(targetId).first();
    const targetExpiresAt=targetExpiry?.disappearing_seconds?new Date(Date.now()+Number(targetExpiry.disappearing_seconds)*1000).toISOString():null;
    await env.DB.prepare("UPDATE messages SET expires_at=? WHERE id=?").bind(targetExpiresAt,newId).run();
    const newMessage={id:newId,conversation_id:targetId,sender_id:user.id,body:source.body,created_at:createdAt,expires_at:targetExpiresAt,username:user.username,display_name:user.display_name,forwarded:true,is_forwarded:1};
    await roomBroadcast(env,targetId,{type:"message",message:newMessage});
    return json({message:newMessage},201);
  }

  const readMatch2 = path.match(/^\/api\/conversations\/([^/]+)\/read$/);
  if (readMatch2 && method === "POST") {
    const conversationId = readMatch2[1];
    if (!(await member(env, conversationId, user.id))) return fail("Conversation not found.", 404);
    const at = new Date().toISOString();
    await env.DB.prepare("UPDATE members SET last_read_at=? WHERE conversation_id=? AND user_id=?").bind(at, conversationId, user.id).run();
    await roomBroadcast(env, conversationId, { type: "read", userId: user.id, at });
    return json({ ok: true, at });
  }


  // ---- No-card D1 attachments and voice notes ----
  const attachmentUpload = path.match(/^\/api\/conversations\/([^/]+)\/attachments$/);
  if (attachmentUpload && method === "POST") {
    const conversationId=attachmentUpload[1];
    if (!(await member(env,conversationId,user.id))) return fail("Conversation not found.",404);
    
    const filename=String(request.headers.get("x-file-name")||"attachment").replace(/[\\/\\\\\x00-\x1f]/g,"_").slice(0,180);
    const contentType=String(request.headers.get("content-type")||"application/octet-stream").split(";")[0].toLowerCase();
    const allowed=/^(image\/(jpeg|png|gif|webp)|application\/pdf|text\/plain|application\/(zip|vnd\.openxmlformats-officedocument\.(wordprocessingml\.document|spreadsheetml\.sheet|presentationml\.presentation))|audio\/(webm|ogg|mpeg|mp4|wav|x-m4a))$/;
    if(!allowed.test(contentType))return fail("This file type is not supported.",415);
    const bytes=await request.arrayBuffer();
    if(!bytes.byteLength||bytes.byteLength>25*1024*1024)return fail("Files must be between 1 byte and 25 MB.",413);
    const attachmentId=id(),messageId=id(),createdAt=new Date().toISOString();
    const expiry=await env.DB.prepare("SELECT disappearing_seconds FROM conversations WHERE id=?").bind(conversationId).first();
    const expiresAt=expiry?.disappearing_seconds?new Date(Date.now()+Number(expiry.disappearing_seconds)*1000).toISOString():null;
    const key="d1:"+attachmentId;
    if(bytes.byteLength>48*1024)return fail("This no-card storage mode supports files up to 48 KB. Larger media needs object storage, which is not enabled.",413);
    const label=contentType.startsWith("audio/")?"Voice message":"Attachment: "+filename;
    try {
      await env.DB.batch([
        env.DB.prepare("INSERT INTO messages(id,conversation_id,sender_id,body,created_at,expires_at) VALUES(?,?,?,?,?,?)").bind(messageId,conversationId,user.id,label,createdAt,expiresAt),
        env.DB.prepare("INSERT INTO attachments(id,message_id,conversation_id,uploader_id,object_key,filename,content_type,size_bytes,data) VALUES(?,?,?,?,?,?,?,?,?)").bind(attachmentId,messageId,conversationId,user.id,key,filename,contentType,bytes.byteLength,new Uint8Array(bytes)),
        env.DB.prepare("UPDATE conversations SET updated_at=? WHERE id=?").bind(createdAt,conversationId)
      ]);
    } catch(error) { throw error; }
    const message={id:messageId,conversation_id:conversationId,sender_id:user.id,body:label,created_at:createdAt,username:user.username,display_name:user.display_name,attachments:[{id:attachmentId,filename,content_type:contentType,size_bytes:bytes.byteLength,url:"/api/attachments/"+attachmentId}]};
    const recipients=await env.DB.prepare("SELECT user_id FROM members WHERE conversation_id=? AND user_id!=?").bind(conversationId,user.id).all();
    if(recipients.results?.length)await env.DB.batch(recipients.results.map(row=>env.DB.prepare("INSERT INTO notifications(id,user_id,conversation_id,actor_id,kind,payload) VALUES(?,?,?,?,?,?)").bind(id(),row.user_id,conversationId,user.id,"attachment",JSON.stringify({messageId,preview:label}))));
    await roomBroadcast(env,conversationId,{type:"message",message});
    return json({message},201);
  }
  const attachmentRoute=path.match(/^\/api\/attachments\/([^/]+)$/);
  if(attachmentRoute&&method==="GET"){
    const item=await env.DB.prepare("SELECT data,filename,content_type,conversation_id FROM attachments WHERE id=?").bind(attachmentRoute[1]).first();
    if(!item||!(await member(env,item.conversation_id,user.id)))return fail("Attachment not found.",404);
    if(!item.data)return fail("Attachment data is unavailable.",404);
    const headers=new Headers();headers.set("content-type",item.content_type);headers.set("content-disposition","inline; filename=\""+item.filename.replace(/["\\]/g,"_")+"\"");headers.set("cache-control","private, no-store");headers.set("x-content-type-options","nosniff");
    return new Response(item.data,{headers});
  }

  // ---- Milestone 2: pins and unread notifications ----
  const pinRoute=path.match(/^\/api\/conversations\/([^/]+)\/pins$/);
  if(pinRoute&&method==="GET"){
    const cid=pinRoute[1];if(!(await member(env,cid,user.id)))return fail("Conversation not found.",404);
    const rows=await env.DB.prepare("SELECT m.id,m.body,m.created_at,m.sender_id,u.display_name,p.pinned_at FROM pinned_messages p JOIN messages m ON m.id=p.message_id JOIN users u ON u.id=m.sender_id WHERE p.conversation_id=? ORDER BY p.pinned_at DESC").bind(cid).all();
    return json({pins:rows.results||[]});
  }
  if(pinRoute&&method==="POST"){
    const cid=pinRoute[1],data=await body(request),mid=String(data?.messageId||"");
    if(!(await member(env,cid,user.id)))return fail("Conversation not found.",404);
    const target=await env.DB.prepare("SELECT id FROM messages WHERE id=? AND conversation_id=?").bind(mid,cid).first();if(!target)return fail("Message not found.",404);
    const count=await env.DB.prepare("SELECT COUNT(*) AS n FROM pinned_messages WHERE conversation_id=?").bind(cid).first();
    if(count.n>=5)return fail("A conversation can have up to five pinned messages.",409);
    await env.DB.prepare("INSERT OR IGNORE INTO pinned_messages(conversation_id,message_id,pinned_by) VALUES(?,?,?)").bind(cid,mid,user.id).run();
    await roomBroadcast(env,cid,{type:"pins_updated"});
    return json({ok:true});
  }
  const unpinRoute=path.match(/^\/api\/conversations\/([^/]+)\/pins\/([^/]+)$/);
  if(unpinRoute&&method==="DELETE"){
    const [,cid,mid]=unpinRoute;if(!(await member(env,cid,user.id)))return fail("Conversation not found.",404);
    await env.DB.prepare("DELETE FROM pinned_messages WHERE conversation_id=? AND message_id=?").bind(cid,mid).run();
    await roomBroadcast(env,cid,{type:"pins_updated"});return json({ok:true});
  }
  if(path==="/api/notifications"&&method==="GET"){
    const rows=await env.DB.prepare("SELECT n.id,n.kind,n.payload,n.created_at,n.read_at,n.conversation_id,u.display_name AS actor_name FROM notifications n LEFT JOIN users u ON u.id=n.actor_id WHERE n.user_id=? ORDER BY n.created_at DESC LIMIT 50").bind(user.id).all();
    const unread=await env.DB.prepare("SELECT COUNT(*) AS n FROM notifications WHERE user_id=? AND read_at IS NULL").bind(user.id).first();
    return json({notifications:rows.results||[],unread:unread.n||0});
  }
  if(path==="/api/notifications/read"&&method==="POST"){
    await env.DB.prepare("UPDATE notifications SET read_at=? WHERE user_id=? AND read_at IS NULL").bind(new Date().toISOString(),user.id).run();return json({ok:true});
  }
  if(path==="/api/notification-preferences"&&method==="GET"){
    const prefs=await env.DB.prepare("SELECT in_app,browser,muted_until FROM notification_preferences WHERE user_id=?").bind(user.id).first();
    return json({preferences:prefs||{in_app:1,browser:1,muted_until:null}});
  }
  if(path==="/api/notification-preferences"&&method==="PATCH"){
    const data=await body(request),inApp=data?.inApp===false?0:1,browser=data?.browser===false?0:1;
    await env.DB.prepare("INSERT INTO notification_preferences(user_id,in_app,browser) VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET in_app=excluded.in_app,browser=excluded.browser").bind(user.id,inApp,browser).run();
    return json({ok:true});
  }

  // ---- Milestone 3: group administration ----
  const groupMembers=path.match(/^\/api\/conversations\/([^/]+)\/members$/);
  if(groupMembers&&method==="GET"){
    const cid=groupMembers[1];if(!(await member(env,cid,user.id)))return fail("Conversation not found.",404);
    const rows=await env.DB.prepare("SELECT u.id,u.username,u.display_name,m.role,m.joined_at FROM members m JOIN users u ON u.id=m.user_id WHERE m.conversation_id=? ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,u.display_name").bind(cid).all();
    return json({members:rows.results||[]});
  }
  const groupAdmin=path.match(/^\/api\/conversations\/([^/]+)\/(?:members\/([^/]+)|details)$/);
  if(groupAdmin&&method==="PATCH"){
    const cid=groupAdmin[1],targetId=groupAdmin[2],data=await body(request);
    const group=await env.DB.prepare("SELECT type,created_by FROM conversations WHERE id=?").bind(cid).first();
    const actor=await env.DB.prepare("SELECT role FROM members WHERE conversation_id=? AND user_id=?").bind(cid,user.id).first();
    if(!group||group.type!=="group"||!actor||!["owner","admin"].includes(actor.role))return fail("Only group administrators can make these changes.",403);
    if(targetId){
      const role=String(data?.role||"member");if(!["admin","member"].includes(role))return fail("Invalid member role.");
      if(targetId===group.created_by)return fail("The group owner cannot be demoted.",403);
      await env.DB.prepare("UPDATE members SET role=? WHERE conversation_id=? AND user_id=?").bind(role,cid,targetId).run();
      await roomBroadcast(env,cid,{type:"group_updated"});return json({ok:true});
    }
    const title=String(data?.title||"").trim(),description=String(data?.description||"").trim();
    if(title.length<2||title.length>60||description.length>500)return fail("Check the group name and description.");
    await env.DB.prepare("UPDATE conversations SET title=?,description=? WHERE id=?").bind(title,description,cid).run();
    await roomBroadcast(env,cid,{type:"group_updated"});return json({ok:true});
  }
  const groupMember=path.match(/^\/api\/conversations\/([^/]+)\/members\/([^/]+)$/);
  if(groupMember&&method==="DELETE"){
    const [,cid,targetId]=groupMember;if(!(await member(env,cid,user.id)))return fail("Conversation not found.",404);
    const group=await env.DB.prepare("SELECT type,created_by FROM conversations WHERE id=?").bind(cid).first();
    const actor=await env.DB.prepare("SELECT role FROM members WHERE conversation_id=? AND user_id=?").bind(cid,user.id).first();
    if(!group||group.type!=="group")return fail("Not a group.",400);
    if(targetId!==user.id&&(!actor||!["owner","admin"].includes(actor.role)))return fail("Only admins can remove other members.",403);
    if(targetId===group.created_by&&targetId!==user.id)return fail("The group owner cannot be removed.",403);
    await env.DB.prepare("DELETE FROM members WHERE conversation_id=? AND user_id=?").bind(cid,targetId).run();
    await roomBroadcast(env,cid,{type:"group_updated",removedUserId:targetId});
    return json({ok:true});
  }
  const groupAdd=path.match(/^\/api\/conversations\/([^/]+)\/members$/);
  if(groupAdd&&method==="POST"){
    const cid=groupAdd[1],data=await body(request);if(!(await member(env,cid,user.id)))return fail("Conversation not found.",404);
    const group=await env.DB.prepare("SELECT type FROM conversations WHERE id=?").bind(cid).first();
    const actor=await env.DB.prepare("SELECT role FROM members WHERE conversation_id=? AND user_id=?").bind(cid,user.id).first();
    if(group?.type!=="group"||!["owner","admin"].includes(actor?.role))return fail("Only admins can add group members.",403);
    const target=String(data?.userId||"");if(!target||!(await env.DB.prepare("SELECT id FROM users WHERE id=?").bind(target).first()))return fail("Choose a valid user.");
    const count=await env.DB.prepare("SELECT COUNT(*) AS n FROM members WHERE conversation_id=?").bind(cid).first();if(count.n>=50)return fail("Groups are limited to 50 members.",409);
    await env.DB.prepare("INSERT OR IGNORE INTO members(conversation_id,user_id,role) VALUES(?,?,'member')").bind(cid,target).run();
    await roomBroadcast(env,cid,{type:"group_updated"});return json({ok:true});
  }


  // Per-user chat controls: archive, mute and disappearing-message duration.
  const settingsRoute=path.match(/^\/api\/conversations\/([^/]+)\/settings$/);
  if(settingsRoute&&method==="PATCH"){
    const cid=settingsRoute[1];if(!(await member(env,cid,user.id)))return fail("Conversation not found.",404);
    const data=await body(request),seconds=Number(data?.disappearingSeconds??0);
    if(![0,86400,604800,7776000].includes(seconds))return fail("Choose off, 24 hours, 7 days or 90 days.");
    const archived=data?.archived?1:0,mutedUntil=data?.mutedUntil?String(data.mutedUntil):null;
    await env.DB.batch([
      env.DB.prepare("UPDATE conversations SET disappearing_seconds=? WHERE id=?").bind(seconds,cid),
      env.DB.prepare("INSERT INTO conversation_settings(user_id,conversation_id,archived,muted_until) VALUES(?,?,?,?) ON CONFLICT(user_id,conversation_id) DO UPDATE SET archived=excluded.archived,muted_until=excluded.muted_until").bind(user.id,cid,archived,mutedUntil)
    ]);
    await roomBroadcast(env,cid,{type:"chat_settings_updated"});
    return json({ok:true,archived,muted_until:mutedUntil,disappearing_seconds:seconds});
  }
  if(path==="/api/starred"&&method==="GET"){
    const rows=await env.DB.prepare("SELECT m.id,m.body,m.created_at,m.conversation_id,c.type,c.title,u.display_name FROM starred_messages s JOIN messages m ON m.id=s.message_id JOIN conversations c ON c.id=m.conversation_id JOIN users u ON u.id=m.sender_id JOIN members mine ON mine.conversation_id=c.id AND mine.user_id=? WHERE s.user_id=? AND (m.expires_at IS NULL OR m.expires_at>?) ORDER BY s.created_at DESC LIMIT 100").bind(user.id,user.id,new Date().toISOString()).all();
    return json({messages:rows.results||[]});
  }
  const starRoute=path.match(/^\/api\/messages\/([^/]+)\/star$/);
  if(starRoute&&(method==="POST"||method==="DELETE")){
    const mid=starRoute[1],msg=await env.DB.prepare("SELECT id,conversation_id FROM messages WHERE id=?").bind(mid).first();
    if(!msg||!(await member(env,msg.conversation_id,user.id)))return fail("Message not found.",404);
    if(method==="POST")await env.DB.prepare("INSERT OR IGNORE INTO starred_messages(user_id,message_id) VALUES(?,?)").bind(user.id,mid).run();
    else await env.DB.prepare("DELETE FROM starred_messages WHERE user_id=? AND message_id=?").bind(user.id,mid).run();
    return json({ok:true,starred:method==="POST"});
  }
  if (path === "/api/ws" && method === "GET") {
    const conversationId = url.searchParams.get("conversationId") || "";
    if (!conversationId || !(await member(env, conversationId, user.id))) return fail("Conversation not found.", 404);
    const stub = env.CHAT_ROOMS.get(env.CHAT_ROOMS.idFromName(conversationId));
    const headers = new Headers(request.headers);
    headers.set("x-chatoid-user", user.id);
    headers.set("x-chatoid-username", user.username);
    headers.set("x-chatoid-display-name", user.display_name);
    return stub.fetch(new Request("https://room/connect", { headers, method: "GET" }));
  }

  return fail("Route not found.", 404);
}

export default {
  async fetch(request, env) {
    try {
      if (new URL(request.url).pathname.startsWith("/api/")) return await api(request, env);
      return env.ASSETS.fetch(request);
    } catch (error) {
      console.error("Chatoid request failed:", error);
      return fail("Something went wrong. Please try again.", 500);
    }
  }
};

export { ChatRoom };
