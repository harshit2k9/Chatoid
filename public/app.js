(() => {
  const $ = id => document.getElementById(id);
  const state = { user:null, conversations:[], active:null, socket:null, mode:"login", searchTimer:null, people:[], selectedMembers:new Set(), typingTimer:null, typingUsers:new Map(), onlineUsers:new Set(), replyTo:null, loadingOlder:false, hasOlder:true, actionMessage:null, pendingConfirm:null, theme:"dark", showArchived:false };
  const initials = value => (value || "?").split(/\s+/).slice(0,2).map(x=>x[0]).join("").toUpperCase();
  const toast = message => { const el=$("toast"); el.textContent=message; el.style.display="block"; clearTimeout(toast.timer); toast.timer=setTimeout(()=>el.style.display="none",2800); };
  const api = async (path, options={}) => {
    const response = await fetch("/api"+path,{...options,headers:{"content-type":"application/json",...(options.headers||{})},credentials:"same-origin"});
    const data = await response.json().catch(()=>({}));
    if(!response.ok) throw new Error(data.error || "Request failed.");
    return data;
  };
  function authView(){ $("auth").classList.remove("hidden"); $("app").classList.add("hidden"); $("app").classList.remove("chat-open"); }
  function appView(){ $("auth").classList.add("hidden"); $("app").classList.remove("hidden"); }
  function setMode(mode){
    state.mode=mode;
    document.querySelectorAll("[data-auth-mode]").forEach(b=>b.classList.toggle("active",b.dataset.authMode===mode));
    $("display-name-wrap").classList.toggle("hidden",mode!=="register");
    $("auth-submit").innerHTML=mode==="login"?'Sign in <span>→</span>':'Create account <span>→</span>';
    $("password").autocomplete=mode==="login"?"current-password":"new-password";
  }
  async function submitAuth(event){
    event.preventDefault();
    const payload={username:$("username").value.trim(),password:$("password").value};
    if(state.mode==="register") payload.displayName=$("display-name").value.trim();
    try{
      const result=await api("/auth/"+(state.mode==="login"?"login":"register"),{method:"POST",body:JSON.stringify(payload)});
      state.user=result.user; await enterApp();
    }catch(error){toast(error.message);}
  }
  async function boot(){
    try{const data=await api("/me");state.user=data.user;await enterApp();}
    catch{authView();}
  }
  async function enterApp(){
    appView();
    $("my-name").textContent=state.user.display_name;
    $("my-handle").textContent="@"+state.user.username;
    $("me-avatar").textContent=initials(state.user.display_name);
    await loadConversations();
  }
  async function loadConversations(){
    try{
      const data=await api("/conversations");state.conversations=data.conversations||[];
      renderThreads();
      if(state.active){const still=state.conversations.find(c=>c.id===state.active.id);if(still)state.active=still;else closeChat();}
    }catch(error){toast(error.message);}
  }
  function conversationName(c){return c.type==="group"?c.title:(c.other_name||c.other_username||"Conversation");}
  function renderThreads(){
    const query=$("search").value.trim().toLowerCase();
    const rows=state.conversations.filter(c=>!!c.archived===state.showArchived&&(conversationName(c).toLowerCase().includes(query)||(c.other_username||"").toLowerCase().includes(query)));
    $("archive-toggle").textContent=state.showArchived?"All chats":"Archived";$("threads").innerHTML=rows.map(c=>{
      const name=conversationName(c), preview=c.last_message|| (c.type==="group"?"Group conversation":"Start a conversation"), unread=Number(c.unread_count||0);
      return '<div class="thread '+(state.active?.id===c.id?'selected':'')+'" data-id="'+c.id+'"><div class="avatar">'+initials(name)+'</div><div class="thread-copy"><b>'+escapeHTML(name)+'</b><small>'+escapeHTML(preview)+'</small></div><span class="thread-meta">'+(c.type==="group"?c.member_count+" members":"")+'</span>'+(unread?'<span class="unread-count">'+unread+'</span>':'')+'</div>';
    }).join("")||'<p class="empty-list">No conversations here yet.<br>Start a new chat to say hello.</p>';
  }
  function escapeHTML(value){return String(value??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
  async function openChat(id){
    const conversation=state.conversations.find(c=>c.id===id);if(!conversation)return;
    state.active=conversation;
    $("welcome").classList.add("hidden");$("chat-view").classList.remove("hidden");$("app").classList.add("chat-open");
    const name=conversationName(conversation);
    $("chat-title").textContent=name;$("chat-avatar").textContent=initials(name);
    $("chat-subtitle").textContent=conversation.type==="group"?conversation.member_count+" members":"Offline";$("group-manage-toggle").classList.toggle("hidden",conversation.type!=="group");
    renderThreads();await loadMessages();connectSocket();loadPins();api("/conversations/"+id+"/read",{method:"POST"}).catch(()=>{});
  }
  function closeSocket(){if(state.socket){state.socket.close();state.socket=null;}state.typingUsers.clear();$("typing").classList.add("hidden");$("typing").textContent="";}
  function connectSocket(){
    closeSocket();if(!state.active)return;
    const protocol=location.protocol==="https:"?"wss:":"ws:";
    const socket=new WebSocket(protocol+"//"+location.host+"/api/ws?conversationId="+encodeURIComponent(state.active.id));
    state.socket=socket;
    socket.onmessage=event=>{
      let data;try{data=JSON.parse(event.data)}catch{return}
      if(data.type==="message"&&data.message){if(!document.querySelector('[data-message="'+data.message.id+'"]'))appendMessage(data.message);loadConversations();if(data.message.sender_id!==state.user.id)notifyIncoming(data.message);}
      if(data.type==="message_updated"&&data.message){const old=document.querySelector('[data-message="'+data.message.id+'"]');if(old)old.replaceWith(messageElement(data.message));}
      if(data.type==="message_deleted"&&data.messageId){document.querySelector('[data-message="'+data.messageId+'"]')?.remove();}
      if(data.type==="reactions_updated"){const node=document.querySelector('[data-message="'+data.messageId+'"]');if(node)renderReactionSummary(node,data.reactions||[]);}
      if(data.type==="read"&&data.userId!==state.user.id){document.querySelectorAll(".message.mine .message-meta").forEach(meta=>{if(!meta.textContent.includes("✓✓"))meta.textContent=meta.textContent.replace(" · ✓"," · ✓✓");});}
      if(data.type==="poll_updated")refreshPoll(data.pollId);if(data.type==="pins_updated")loadPins();if(data.type==="group_updated"){loadConversations();if(state.active?.type==="group")loadGroupManagement();}
      if(data.type==="presence_snapshot"){state.onlineUsers=new Set((data.users||[]).map(person=>person.userId));if(state.active?.type==="direct")$("chat-subtitle").textContent=state.onlineUsers.has(state.active.other_user_id)?"Online":"Offline";}
      if(data.type==="presence"){if(data.online)state.onlineUsers.add(data.userId);else state.onlineUsers.delete(data.userId);if(state.active?.type==="direct"&&data.userId!==state.user.id)$("chat-subtitle").textContent=data.online?"Online":"Offline";}
      if(data.type==="typing"&&data.userId!==state.user.id){if(data.active)state.typingUsers.set(data.userId,data.displayName||data.username||"Someone");else state.typingUsers.delete(data.userId);const names=[...state.typingUsers.values()];$("typing").textContent=names.length===1?names[0]+" is typing…":names.length===2?names.join(" and ")+" are typing…":names.length>2?names.length+" people are typing…":"";$("typing").classList.toggle("hidden",names.length===0);}
    };
    socket.onclose=()=>{if(state.socket===socket&&state.active)setTimeout(()=>{if(state.active)connectSocket()},2500)};
  }
  async function loadMessages(){
    if(!state.active)return;
    try{
      const box=$("messages"),data=await api("/conversations/"+state.active.id+"/messages?limit=50");
      box.innerHTML="";state.hasOlder=(data.messages||[]).length===50;
      (data.messages||[]).forEach(appendMessage);box.scrollTop=box.scrollHeight;
      api("/conversations/"+state.active.id+"/read",{method:"POST"}).catch(()=>{});
    }catch(error){toast(error.message);}
  }
  async function loadOlderMessages(){
    const box=$("messages");
    if(state.loadingOlder||!state.hasOlder||!state.active||!box.firstElementChild)return;
    state.loadingOlder=true;const previousHeight=box.scrollHeight,first=box.firstElementChild;
    try{
      const data=await api("/conversations/"+state.active.id+"/messages?limit=50&before="+encodeURIComponent(first.querySelector(".message-meta")?.dataset.createdAt||first.dataset.createdAt||""));
      const messages=data.messages||[];state.hasOlder=messages.length===50;
      messages.reverse().forEach(message=>prependMessage(message));
      box.scrollTop=box.scrollHeight-previousHeight;
    }catch(error){toast(error.message);}finally{state.loadingOlder=false;}
  }
  function renderReactionSummary(node,reactions){
    let wrap=node.querySelector(".reaction-list");if(!wrap){wrap=document.createElement("div");wrap.className="reaction-list";node.append(wrap);}
    wrap.innerHTML="";reactions.forEach(r=>{const chip=document.createElement("button");chip.className="reaction-chip";chip.type="button";chip.textContent=r.emoji+" "+r.count;chip.onclick=()=>toggleReaction(node.dataset.message,r.emoji);wrap.append(chip);});
  }
  function messageElement(message){
    const el=document.createElement("article");el.className="message"+(message.sender_id===state.user.id?" mine":"");el.dataset.message=message.id;el.dataset.createdAt=message.created_at;
    if(message.reply_body){const quote=document.createElement("div");quote.className="reply-quote";quote.textContent=(message.reply_sender||"Message")+": "+message.reply_body;el.append(quote);}
    if(message.forwarded||message.is_forwarded){const forwarded=document.createElement("small");forwarded.className="forwarded-label";forwarded.textContent="↗ Forwarded";el.append(forwarded);}
    const content=document.createElement("div");content.className="message-body";
    const urlPattern=/(https?:\/\/[^\s]+)/g;let last=0,match;while((match=urlPattern.exec(message.body||""))){content.append(document.createTextNode(message.body.slice(last,match.index)));try{const parsed=new URL(match[0]);if(["http:","https:"].includes(parsed.protocol)){const link=document.createElement("a");link.href=parsed.href;link.target="_blank";link.rel="noopener noreferrer";link.textContent=match[0];content.append(link);}else content.append(document.createTextNode(match[0]));}catch{content.append(document.createTextNode(match[0]));}last=urlPattern.lastIndex;}content.append(document.createTextNode((message.body||"").slice(last)));el.append(content);
    (message.attachments||[]).forEach(file=>{const card=document.createElement("a");card.className="attachment-card";card.href=file.url;card.target="_blank";card.rel="noopener noreferrer";card.textContent=(file.content_type||"").startsWith("image/")?"▧ "+file.filename:"📎 "+file.filename+" · "+Math.ceil(file.size_bytes/1024)+" KB";if((file.content_type||"").startsWith("image/")){const img=document.createElement("img");img.src=file.url;img.alt=file.filename;img.loading="lazy";card.textContent="";card.append(img);}el.append(card);});
    const meta=document.createElement("div");meta.className="message-meta";meta.dataset.createdAt=message.created_at;
    const time=new Date(message.created_at).toLocaleTimeString([],{hour:"2-digit",minute:"2-digit"});if(message.is_starred){const star=document.createElement("small");star.className="starred-mark";star.textContent="★ Starred";el.append(star);}
    meta.textContent=(message.sender_id===state.user.id?"You":message.display_name||message.username)+" · "+time+(message.edited_at?" · edited":"")+(message.sender_id===state.user.id?(message.recipient_count&&message.read_count>=message.recipient_count?" · ✓✓":" · ✓"):"");el.append(meta);
    const actions=document.createElement("div");actions.className="message-actions";
    const reply=document.createElement("button");reply.textContent="↩";reply.title="Reply";reply.onclick=()=>setReply(message);
    const react=document.createElement("button");react.textContent="☺";react.title="React";react.onclick=()=>showReactionPicker(message.id);
    actions.append(reply,react);
    if(message.sender_id===state.user.id){const edit=document.createElement("button");edit.textContent="Edit";edit.onclick=()=>editMessage(message);const del=document.createElement("button");del.textContent="Delete";del.onclick=()=>deleteMessage(message.id);actions.append(edit,del);}
    const forward=document.createElement("button");forward.textContent="Forward";forward.onclick=()=>forwardMessage(message.id);actions.append(forward);el.append(actions);el.addEventListener("contextmenu",event=>{event.preventDefault();showMessageMenu(message,event.clientX,event.clientY);});
    el.addEventListener("click",event=>{if(matchMedia("(hover: none)").matches&&!event.target.closest(".message-actions"))el.classList.toggle("actions-open");});
    if(message.is_poll){const poll=document.createElement("div");poll.className="poll-card";poll.dataset.pollId=message.poll_id;poll.textContent="Loading poll…";el.append(poll);loadPoll(message.poll_id,poll);}\n    if(message.reaction_summary){const reactions=message.reaction_summary.split("|").filter(Boolean).map(x=>{const [emoji,count]=x.split(":");return {emoji,count:Number(count)};});renderReactionSummary(el,reactions);}
    return el;
  }
  function appendMessage(message){
    if(document.querySelector('[data-message="'+message.id+'"]'))return;
    const box=$("messages"),nearBottom=box.scrollHeight-box.scrollTop-box.clientHeight<120;
    box.append(messageElement(message));if(nearBottom)box.scrollTop=box.scrollHeight;
  }
  function prependMessage(message){if(document.querySelector('[data-message="'+message.id+'"]'))return;$("messages").prepend(messageElement(message));}
  function setReply(message){
    state.replyTo=message;
    $("reply-preview-text").textContent=(message.display_name||message.username||"Message")+": "+message.body.slice(0,140);
    $("reply-preview").classList.remove("hidden");$("message").focus();
  }
  function clearReply(){state.replyTo=null;$("reply-preview").classList.add("hidden");}
  async function showReactionPicker(messageId){
    state.actionMessage=messageId;
    const host=$("reaction-options");host.innerHTML="";
    ["👍","❤️","😂","😮","😢","🔥"].forEach(emoji=>{const b=document.createElement("button");b.type="button";b.className="reaction-option";b.textContent=emoji;b.onclick=async()=>{$("reaction-dialog").close();await toggleReaction(messageId,emoji);};host.append(b);});
    $("reaction-dialog").showModal();
  }
  async function toggleReaction(messageId,emoji){
    try{await api("/messages/"+messageId+"/reactions",{method:"POST",body:JSON.stringify({emoji})});}
    catch(error){toast(error.message);}
  }
  async function editMessage(message){
    state.actionMessage=message;
    $("edit-value").value=message.body;
    $("edit-dialog").showModal();
    $("edit-value").focus();
  }
  async function saveEditedMessage(){
    const message=state.actionMessage,body=$("edit-value").value.trim();
    if(!message||!body||body===message.body){$("edit-dialog").close();return;}
    try{const data=await api("/messages/"+message.id,{method:"PATCH",body:JSON.stringify({body})});const old=document.querySelector('[data-message="'+message.id+'"]');if(old)old.replaceWith(messageElement(data.message));$("edit-dialog").close();}
    catch(error){toast(error.message);}
  }
  async function deleteMessage(messageId){
    state.actionMessage=messageId;
    $("confirm-title").textContent="Delete this message?";
    $("confirm-copy").textContent="This message will be removed for everyone in this conversation.";
    $("confirm-accept").textContent="Delete message";
    state.pendingConfirm=async()=>{await api("/messages/"+messageId,{method:"DELETE"});document.querySelector('[data-message="'+messageId+'"]')?.remove();};
    $("confirm-dialog").showModal();
  }
  async function forwardMessage(messageId){
    const choices=state.conversations.filter(c=>c.id!==state.active?.id);
    if(!choices.length){toast("Start another conversation before forwarding.");return;}
    state.actionMessage=messageId;
    const host=$("forward-list");host.innerHTML="";
    choices.forEach(c=>{
      const row=document.createElement("div");row.className="person-row forward-choice";
      const avatar=document.createElement("div");avatar.className="avatar";avatar.textContent=initials(conversationName(c));
      const copy=document.createElement("div");copy.className="person-copy";
      const name=document.createElement("b");name.textContent=conversationName(c);
      const type=document.createElement("small");type.textContent=c.type==="group"?"Group conversation":"Direct conversation";
      copy.append(name,type);
      const choose=document.createElement("button");choose.type="button";choose.textContent="Forward";
      choose.onclick=async()=>{
        choose.disabled=true;
        try{await api("/messages/forward",{method:"POST",body:JSON.stringify({messageId,conversationId:c.id})});$("forward-dialog").close();toast("Message forwarded to "+conversationName(c)+".");await loadConversations();}
        catch(error){choose.disabled=false;toast(error.message);}
      };
      row.append(avatar,copy,choose);host.append(row);
    });
    $("forward-dialog").showModal();
  }
  function showMessageMenu(message,x,y){
    const menu=$("context-menu");menu.innerHTML="";
    const add=(label,fn)=>{const b=document.createElement("button");b.type="button";b.textContent=label;b.onclick=()=>{menu.classList.add("hidden");fn();};menu.append(b);};
    add("Reply",()=>setReply(message));add("React",()=>showReactionPicker(message.id));
    if(message.sender_id===state.user.id){add("Edit",()=>editMessage(message));add("Delete",()=>deleteMessage(message.id));}
    add("Forward",()=>forwardMessage(message.id));add(message.is_starred?"Remove star":"Star message",()=>starMessage(message.id,!message.is_starred));if(state.active?.type==="group"||state.active?.type==="direct")add("Pin",()=>pinMessage(message.id));
    menu.classList.remove("hidden");menu.style.left=Math.max(8,Math.min(x,innerWidth-menu.offsetWidth-8))+"px";menu.style.top=Math.max(8,Math.min(y,innerHeight-menu.offsetHeight-8))+"px";
  }
  function applyTheme(theme){
    state.theme=theme==="light"?"light":"dark";document.documentElement.dataset.theme=state.theme;
    $("theme-toggle").textContent=state.theme==="dark"?"☼":"☾";
    $("theme-toggle").title=state.theme==="dark"?"Switch to light theme":"Switch to dark theme";
    try{localStorage.setItem("chatoid-theme",state.theme);}catch{}
  }
  function searchVisibleMessages(){
    const q=$("message-search").value.trim().toLowerCase(),items=[...$("messages").querySelectorAll(".message")];
    let count=0;items.forEach(item=>{const match=!q||item.querySelector(".message-body")?.textContent.toLowerCase().includes(q);item.classList.toggle("search-hidden",!match);if(match&&q)count++;});
    $("message-search-count").textContent=q?count+" match"+(count===1?"":"es"):"";
    const first=$("messages").querySelector(".message:not(.search-hidden)");if(q&&first)first.scrollIntoView({block:"center"});
  }

  async function uploadAttachment(file,voice=false){
    if(!state.active)return;
    const headers={"content-type":file.type||"application/octet-stream","x-file-name":voice?"voice-message.webm":file.name};
    try{
      const response=await fetch("/api/conversations/"+state.active.id+"/attachments",{method:"POST",headers,body:file,credentials:"same-origin"});
      const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||"Upload failed.");
      appendMessage(data.message);loadConversations();toast(voice?"Voice message sent.":"Attachment sent.");
    }catch(error){toast(error.message);}
  }
  async function uploadSelectedFiles(){const files=[...$("attachment-input").files];$("attachment-input").value="";for(const file of files){if(file.size>48*1024){toast(file.name+" exceeds the 48 KB no-card storage limit.");continue;}await uploadAttachment(file);}}
  let voiceRecorder=null,voiceChunks=[];
  async function toggleVoiceRecording(){
    if(voiceRecorder?.state==="recording"){voiceRecorder.stop();$("voice-button").textContent="🎙";$("voice-button").classList.remove("recording");return;}
    if(!navigator.mediaDevices?.getUserMedia||!window.MediaRecorder){toast("Voice recording is not supported in this browser.");return;}
    try{const stream=await navigator.mediaDevices.getUserMedia({audio:true});voiceChunks=[];voiceRecorder=new MediaRecorder(stream);voiceRecorder.ondataavailable=e=>{if(e.data.size)voiceChunks.push(e.data);const total=voiceChunks.reduce((n,c)=>n+c.size,0);if(total>48*1024){toast("Voice note reached the 48 KB no-card limit; recording stopped.");voiceRecorder.stop();$("voice-button").textContent="🎙";$("voice-button").classList.remove("recording");}};voiceRecorder.onstop=async()=>{const blob=new Blob(voiceChunks,{type:voiceRecorder.mimeType||"audio/webm"});stream.getTracks().forEach(t=>t.stop());if(blob.size&&blob.size<=48*1024)await uploadAttachment(new File([blob],"voice-message.webm",{type:blob.type}),true);};voiceRecorder.start(500);$("voice-button").textContent="■";$("voice-button").classList.add("recording");}
    catch(error){toast("Microphone permission was not granted.");}
  }
  async function pinMessage(messageId){try{await api("/conversations/"+state.active.id+"/pins",{method:"POST",body:JSON.stringify({messageId})});toast("Message pinned.");await loadPins();}catch(error){toast(error.message);}}
  async function loadPins(){
    if(!state.active)return;try{const data=await api("/conversations/"+state.active.id+"/pins");const host=$("pins-list"),strip=$("pinned-strip");host.innerHTML="";strip.innerHTML="";
      (data.pins||[]).forEach(pin=>{const row=document.createElement("div");row.className="person-row";const copy=document.createElement("div");copy.className="person-copy";const title=document.createElement("b");title.textContent=pin.display_name||"Pinned message";const body=document.createElement("small");body.textContent=pin.body;copy.append(title,body);row.append(copy);const remove=document.createElement("button");remove.textContent="Unpin";remove.onclick=async()=>{await api("/conversations/"+state.active.id+"/pins/"+pin.id,{method:"DELETE"});loadPins();};row.append(remove);host.append(row);});
      if(data.pins?.length){strip.classList.remove("hidden");const p=data.pins[0];strip.textContent="📌 "+p.display_name+": "+p.body;}else strip.classList.add("hidden");
    }catch(error){toast(error.message);}
  }
  async function openNotifications(){
    try{const data=await api("/notifications");$("notifications-list").innerHTML="";
      (data.notifications||[]).forEach(n=>{const row=document.createElement("div");row.className="person-row";const copy=document.createElement("div");copy.className="person-copy";const title=document.createElement("b");title.textContent=n.actor_name||"Chatoid";const body=document.createElement("small");let payload={};try{payload=JSON.parse(n.payload||"{}")}catch{}body.textContent=payload.preview||"New activity";copy.append(title,body);row.append(copy);$("notifications-list").append(row);});
      if(!data.notifications?.length)$("notifications-list").innerHTML='<p class="empty-list">You are all caught up.</p>';
      $("notification-badge").textContent=data.unread||0;$("notification-badge").classList.toggle("hidden",!data.unread);$("notifications-dialog").showModal();
    }catch(error){toast(error.message);}
  }
  async function notifyIncoming(message){
    if(!("Notification" in window)||Notification.permission!=="granted"||document.visibilityState==="visible")return;
    const chat=state.conversations.find(item=>item.id===message.conversation_id);
    if(chat?.muted_until&&new Date(chat.muted_until)>new Date())return;
    try{const prefs=await api("/notification-preferences");if(prefs.preferences.browser)new Notification(message.display_name||"New message",{body:message.body,tag:message.id});}catch{}
  }
  async function loadGroupManagement(){
    if(!state.active||state.active.type!=="group")return;
    try{const data=await api("/conversations/"+state.active.id+"/members");$("group-members-list").innerHTML="";
      data.members.forEach(person=>{const row=document.createElement("div");row.className="person-row";const copy=document.createElement("div");copy.className="person-copy";const b=document.createElement("b");b.textContent=person.display_name;const small=document.createElement("small");small.textContent="@"+person.username+" · "+person.role;copy.append(b,small);row.append(copy);
        if(["owner","admin"].includes(data.members.find(m=>m.id===state.user.id)?.role)&&person.id!==state.user.id){const role=document.createElement("button");role.textContent=person.role==="admin"?"Make member":"Make admin";role.onclick=async()=>{await api("/conversations/"+state.active.id+"/members/"+person.id,{method:"PATCH",body:JSON.stringify({role:person.role==="admin"?"member":"admin"})});loadGroupManagement();};const remove=document.createElement("button");remove.textContent="Remove";remove.onclick=async()=>{await api("/conversations/"+state.active.id+"/members/"+person.id,{method:"DELETE"});loadGroupManagement();};row.append(role,remove);} $("group-members-list").append(row);
      });
    }catch(error){toast(error.message);}
  }
  async function openGroupManagement(){if(!state.active||state.active.type!=="group")return;$("manage-group-title").value=state.active.title||"";$("manage-group-description").value=state.active.description||"";$("group-manage-dialog").showModal();await loadGroupManagement();}
  async function saveGroupDetails(){try{await api("/conversations/"+state.active.id+"/details",{method:"PATCH",body:JSON.stringify({title:$("manage-group-title").value,description:$("manage-group-description").value})});$("group-manage-dialog").close();await loadConversations();toast("Group details saved.");}catch(error){toast(error.message);}}
  async function addGroupMember(person){try{await api("/conversations/"+state.active.id+"/members",{method:"POST",body:JSON.stringify({userId:person.id})});$("group-add-results").innerHTML="";await loadGroupManagement();toast("Member added.");}catch(error){toast(error.message);}}
  let sendingMessage=false;
  async function sendMessage(event){
    event.preventDefault();if(sendingMessage)return;const text=$("message").value.trim();if(!text||!state.active)return;
    sendingMessage=true;
    const button=$("send-button");if(button)button.disabled=true;
    try{const data=await api("/conversations/"+state.active.id+"/messages",{method:"POST",body:JSON.stringify({body:text,replyToId:state.replyTo?.id||null})});$("message").value="";clearReply();appendMessage(data.message);api("/conversations/"+state.active.id+"/read",{method:"POST"}).catch(()=>{});sendTyping(false);loadConversations();}
    catch(error){toast(error.message);}finally{sendingMessage=false;if(button)button.disabled=false;$("message").focus();}
  }
  function sendTyping(active){if(state.socket?.readyState===WebSocket.OPEN)state.socket.send(JSON.stringify({type:"typing",active}));}
  async function searchPeople(query,target){
    if(query.trim().length<2){target.innerHTML="";return [];}
    try{
      const data=await api("/users?q="+encodeURIComponent(query.trim()));
      target.innerHTML="";
      data.users.forEach(person=>{
        const row=document.createElement("div");row.className="person-row";
        const avatar=document.createElement("div");avatar.className="avatar";avatar.textContent=initials(person.display_name);
        const copy=document.createElement("div");copy.className="person-copy";
        const name=document.createElement("b");name.textContent=person.display_name;
        const handle=document.createElement("small");handle.textContent="@"+person.username;
        copy.append(name,handle);
        const button=document.createElement("button");button.textContent="Message";
        button.onclick=async()=>{try{const result=await api("/conversations",{method:"POST",body:JSON.stringify({type:"direct",otherUserId:person.id})});$("people-dialog").close();await loadConversations();openChat(result.id);}catch(error){toast(error.message)}};
        row.append(avatar,copy,button);target.append(row);
      });
      if(!data.users.length)target.innerHTML='<p class="empty-list">No matching people found.</p>';
      return data.users;
    }catch(error){toast(error.message);return [];}
  }
  function openPeople(){ $("people-search").value="";$("people-results").innerHTML="";$("people-dialog").showModal();$("people-search").focus(); }
  function openGroup(){state.selectedMembers.clear();$("group-title").value="";$("group-search").value="";$("group-results").innerHTML="";$("create-group").disabled=true;$("group-dialog").showModal();}
  async function groupSearch(){
    const query=$("group-search").value.trim();if(query.length<2){$("group-results").innerHTML="";return;}
    try{
      const data=await api("/users?q="+encodeURIComponent(query));$("group-results").innerHTML="";
      data.users.forEach(person=>{
        const row=document.createElement("div");row.className="person-row";
        const avatar=document.createElement("div");avatar.className="avatar";avatar.textContent=initials(person.display_name);
        const copy=document.createElement("div");copy.className="person-copy";copy.innerHTML='<b>'+escapeHTML(person.display_name)+'</b><small>@'+escapeHTML(person.username)+'</small>';
        const button=document.createElement("button");button.textContent=state.selectedMembers.has(person.id)?"Added":"Add";button.disabled=state.selectedMembers.has(person.id);
        button.onclick=()=>{state.selectedMembers.add(person.id);button.textContent="Added";button.disabled=true;$("create-group").disabled=state.selectedMembers.size===0;};
        row.append(avatar,copy,button);$("group-results").append(row);
      });
      if(!data.users.length)$("group-results").innerHTML='<p class="empty-list">No matching people found.</p>';
    }catch(error){toast(error.message);}
  }
  async function createGroup(){
    try{const result=await api("/conversations",{method:"POST",body:JSON.stringify({type:"group",title:$("group-title").value,memberIds:[...state.selectedMembers]})});$("group-dialog").close();await loadConversations();openChat(result.id);}
    catch(error){toast(error.message);}
  }
  
  async function loadPoll(pollId,container){try{const data=await api("/polls/"+pollId+"/votes");container.innerHTML="";const title=document.createElement("b");title.textContent=data.poll.question;container.append(title);data.options.forEach(option=>{const row=document.createElement("label");row.className="poll-option-row";const input=document.createElement("input");input.type=data.poll.multiple_choice?"checkbox":"radio";input.name="poll-"+pollId;input.value=option.id;input.checked=!!option.selected;const copy=document.createElement("span");copy.textContent=option.option_text;const count=document.createElement("small");count.textContent=option.votes+" votes";row.append(input,copy,count);container.append(row);});const vote=document.createElement("button");vote.className="secondary-btn";vote.textContent="Vote";vote.onclick=async()=>{try{await api("/polls/"+pollId+"/votes",{method:"POST",body:JSON.stringify({optionIds:[...container.querySelectorAll("input:checked")].map(x=>x.value)})});await loadPoll(pollId,container);}catch(e){toast(e.message);}};container.append(vote);const total=document.createElement("small");total.className="poll-total";total.textContent=data.total+" total votes";container.append(total);}catch(e){container.textContent=e.message;}}
  async function refreshPoll(pollId){const el=document.querySelector('.poll-card[data-poll-id="'+pollId+'"]');if(el)await loadPoll(pollId,el);}
  async function createPoll(){const question=$("poll-question").value.trim(),options=[...$("poll-options").querySelectorAll(".poll-option")].map(x=>x.value.trim()).filter(Boolean);if(!question||options.length<2){toast("Add a question and at least two options.");return;}try{await api("/conversations/"+state.active.id+"/polls",{method:"POST",body:JSON.stringify({question,options,multipleChoice:$("poll-multiple").checked})});$("poll-dialog").close();$("poll-question").value="";$("poll-multiple").checked=false;$("poll-options").innerHTML='<input class="modal-input poll-option" maxlength="100" placeholder="Option 1"><input class="modal-input poll-option" maxlength="100" placeholder="Option 2">';await loadMessages();}catch(e){toast(e.message);}}
  function addPollOption(){const list=$("poll-options"),count=list.querySelectorAll(".poll-option").length;if(count>=10)return toast("A poll can have up to 10 options.");const input=document.createElement("input");input.className="modal-input poll-option";input.maxLength=100;input.placeholder="Option "+(count+1);list.append(input);}
  async function starMessage(messageId,starred){
    try{await api("/messages/"+messageId+"/star",{method:starred?"POST":"DELETE"});const node=document.querySelector('[data-message="'+messageId+'"]');if(node){const mark=node.querySelector(".starred-mark");if(starred&&!mark){const label=document.createElement("small");label.className="starred-mark";label.textContent="★ Starred";node.append(label);}else if(!starred&&mark)mark.remove();}toast(starred?"Message starred.":"Star removed.");}
    catch(error){toast(error.message);}
  }
  async function saveChatSettings(){
    if(!state.active)return;
    try{
      await api("/conversations/"+state.active.id+"/settings",{method:"PATCH",body:JSON.stringify({
        archived:$("chat-archive").checked,
        mutedUntil:$("chat-mute").value?new Date(Date.now()+Number($("chat-mute").value)*1000).toISOString():null,
        disappearingSeconds:Number($("chat-disappearing").value)
      })});
      await loadConversations();$("info-dialog").close();toast("Chat settings saved.");
    }catch(error){toast(error.message);}
  }

  function openProfile(){$("profile-name").value=state.user.display_name;$("profile-about").value=state.user.about||"";$("profile-dialog").showModal();}
  async function saveProfile(){
    try{const data=await api("/me",{method:"PATCH",body:JSON.stringify({displayName:$("profile-name").value,about:$("profile-about").value})});state.user=data.user;$("my-name").textContent=state.user.display_name;$("me-avatar").textContent=initials(state.user.display_name);$("profile-dialog").close();toast("Profile updated.");}
    catch(error){toast(error.message);}
  }
  function closeChat(){closeSocket();state.active=null;$("chat-view").classList.add("hidden");$("welcome").classList.remove("hidden");$("app").classList.remove("chat-open");renderThreads();}
  function bind(){
    $("auth-form").addEventListener("submit",submitAuth);
    document.querySelectorAll("[data-auth-mode]").forEach(button=>button.addEventListener("click",()=>setMode(button.dataset.authMode)));
    $("logout").onclick=async()=>{closeSocket();await api("/auth/logout",{method:"POST"});state.user=null;state.active=null;authView();};
    $("threads").onclick=event=>{const row=event.target.closest("[data-id]");if(row)openChat(row.dataset.id);};$("archive-toggle").onclick=()=>{state.showArchived=!state.showArchived;renderThreads();};
    $("search").oninput=renderThreads;$("new-chat").onclick=openPeople;$("new-group").onclick=openGroup;$("profile-open").onclick=openProfile;
    $("people-search").oninput=()=>{clearTimeout(state.searchTimer);state.searchTimer=setTimeout(()=>searchPeople($("people-search").value,$("people-results")),220);};
    $("group-search").oninput=()=>{clearTimeout(state.searchTimer);state.searchTimer=setTimeout(groupSearch,220);};
    $("group-title").oninput=()=>{$("create-group").disabled=state.selectedMembers.size===0||$("group-title").value.trim().length<2;};
    $("create-group").onclick=createGroup;$("save-profile").onclick=saveProfile;$("mobile-back").onclick=closeChat;
    $("save-chat-settings").onclick=saveChatSettings;$("chat-info").onclick=()=>{if(!state.active)return;$("info-title").textContent=conversationName(state.active);$("info-description").textContent=state.active.type==="group"?"A Chatoid group conversation. "+state.active.member_count+" members.":"A private direct conversation.";
      $("chat-archive").checked=!!state.active.archived;
      $("chat-mute").value=state.active.muted_until&&new Date(state.active.muted_until)>new Date()?String(Math.max(3600,Math.round((new Date(state.active.muted_until)-Date.now())/1000))):"";
      $("chat-disappearing").value=String(state.active.disappearing_seconds||0);
      $("info-dialog").showModal();};
    
    $("attach-button").onclick=()=>$("attachment-input").click();$("attachment-input").onchange=uploadSelectedFiles;$("voice-button").onclick=toggleVoiceRecording;
    $("poll-button").onclick=()=>{if(!state.active)return toast("Open a chat first.");$("poll-dialog").showModal();};$("poll-add-option").onclick=addPollOption;$("poll-create").onclick=createPoll;\n    $("notification-toggle").onclick=openNotifications;$("notifications-read").onclick=async()=>{await api("/notifications/read",{method:"POST"});$("notification-badge").classList.add("hidden");$("notifications-dialog").close();};$("notifications-enable").onclick=async()=>{if("Notification" in window){const permission=await Notification.requestPermission();toast(permission==="granted"?"Browser notifications enabled.":"Notification permission not granted.");}};$("pins-toggle").onclick=async()=>{await loadPins();$("pins-dialog").showModal();};$("group-manage-toggle").onclick=openGroupManagement;$("save-group-details").onclick=saveGroupDetails;
    $("group-add-search").oninput=async()=>{const q=$("group-add-search").value.trim();if(q.length<2){$("group-add-results").innerHTML="";return;}try{const data=await api("/users?q="+encodeURIComponent(q));$("group-add-results").innerHTML="";data.users.forEach(person=>{const b=document.createElement("button");b.className="secondary-btn";b.textContent="Add "+person.display_name;b.onclick=()=>addGroupMember(person);$("group-add-results").append(b);});}catch(error){toast(error.message);}};
    $("theme-toggle").onclick=()=>applyTheme(state.theme==="dark"?"light":"dark");
    $("message-search-toggle").onclick=()=>{$("message-search-bar").classList.toggle("hidden");if(!$("message-search-bar").classList.contains("hidden"))$("message-search").focus();else{$("message-search").value="";searchVisibleMessages();}};
    $("message-search").oninput=searchVisibleMessages;
    $("message-search-clear").onclick=()=>{$("message-search").value="";searchVisibleMessages();$("message-search").focus();};
    $("edit-save").onclick=saveEditedMessage;
    $("edit-cancel").onclick=()=>$("edit-dialog").close();
    $("confirm-cancel").onclick=()=>$("confirm-dialog").close();
    $("confirm-accept").onclick=async()=>{const action=state.pendingConfirm;$("confirm-dialog").close();if(action)try{await action();}catch(error){toast(error.message);}};
    $("send-form").onsubmit=sendMessage;
    $("reply-cancel").onclick=clearReply;
    $("messages").addEventListener("scroll",()=>{if($("messages").scrollTop<90)loadOlderMessages();});
    $("message").addEventListener("keydown",event=>{if(event.key==="Enter"&&!event.shiftKey&&!event.isComposing){event.preventDefault();if(!sendingMessage)$("send-form").requestSubmit();}});
    $("message").oninput=()=>{sendTyping(true);clearTimeout(state.typingTimer);state.typingTimer=setTimeout(()=>sendTyping(false),1200);};
    if("serviceWorker" in navigator)navigator.serviceWorker.register("/sw.js").catch(()=>{});
  }
  document.addEventListener("click",event=>{if(!event.target.closest("#context-menu"))$("context-menu").classList.add("hidden");});
  document.addEventListener("keydown",event=>{if(event.key==="Escape")$("context-menu").classList.add("hidden");});
  document.addEventListener("DOMContentLoaded",()=>{bind();setMode("login");try{applyTheme(localStorage.getItem("chatoid-theme")||"dark");}catch{applyTheme("dark");}boot();});
})();
