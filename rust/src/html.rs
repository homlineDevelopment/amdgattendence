//! Server-rendered pages. Plain HTML forms, so no JavaScript is required.

use crate::model::{Staff, POSITIONS, STATUSES};

pub fn esc(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&#39;")
}

const CSS: &str = r#"
:root{--navy:#1f3a5f;--muted:#5b6573}
*{box-sizing:border-box}
body{margin:0;font-family:system-ui,Arial,sans-serif;background:#f4f6fa;color:#222}
header.top{background:var(--navy);color:#fff;padding:14px 20px;display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}
header.top a{color:#fff}
main{padding:20px;max-width:1000px;margin:0 auto}
.card{background:#fff;border-radius:10px;padding:16px;box-shadow:0 1px 3px rgba(0,0,0,.08);margin-bottom:16px}
.center{text-align:center}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
table{width:100%;border-collapse:collapse}
th,td{text-align:left;padding:8px;border-bottom:1px solid #eee;font-size:14px;vertical-align:top}
th.label{width:35%;color:var(--muted);font-weight:600}
tr.clickable{cursor:pointer}
tr.clickable:hover{background:#f5f8fc}
button,.button{background:var(--navy);color:#fff;border:0;border-radius:6px;padding:8px 14px;cursor:pointer;font:inherit;text-decoration:none;display:inline-block;margin:0 6px 6px 0}
button.secondary,.button.secondary{background:#e5e9f0;color:#222}
button.danger{background:#b42318}
input,select,textarea{width:100%;padding:8px;border:1px solid #ccd3df;border-radius:6px;font:inherit;margin:4px 0 10px}
label{display:block;font-size:13px;color:#444}
.badge{padding:2px 8px;border-radius:10px;font-size:12px;background:#e5e9f0}
.msg{padding:10px;border-radius:6px;margin-bottom:12px}
.msg.err{background:#fde8e7;color:#8a1c14}
.msg.ok{background:#e6f6ec;color:#17603a}
.photo{width:120px;height:140px;object-fit:cover;border-radius:6px;background:#dde3ec;display:block;margin-bottom:8px}
.muted{color:var(--muted);font-size:14px}
@media(max-width:640px){.grid{grid-template-columns:1fr}}
"#;

pub fn layout(title: &str, who: Option<&str>, body: &str) -> String {
    let header_right = match who {
        Some(email) => format!(
            r#"<div class="row"><span style="font-size:13px;opacity:.85">{}</span><a class="button secondary" href="/logout">Sign out</a></div>"#,
            esc(email)
        ),
        None => String::new(),
    };
    format!(
        r#"<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>{title}</title><style>{CSS}</style></head>
<body><header class="top"><a href="/" style="text-decoration:none"><strong>AMDG Staff &amp; Intern Portal</strong></a>{header_right}</header>
<main>{body}</main></body></html>"#,
        title = esc(title),
    )
}

pub fn flash(msg: Option<&str>, ok: bool) -> String {
    match msg {
        Some(m) if !m.is_empty() => format!(r#"<div class="msg {}">{}</div>"#, if ok { "ok" } else { "err" }, esc(m)),
        _ => String::new(),
    }
}

pub fn sign_in(error: Option<&str>) -> String {
    let err = error.map(|e| format!(r#"<div class="msg err">{}</div>"#, esc(e))).unwrap_or_default();
    layout(
        "Sign in",
        None,
        &format!(
            r#"<div class="card" style="max-width:420px;margin:40px auto"><h2>Sign in</h2>
{err}
<form method="post" action="/login">
<label>Email<input name="email" type="email" required autofocus></label>
<label>Password<input name="password" type="password" required></label>
<button type="submit">Sign in</button>
</form></div>"#
        ),
    )
}

pub fn denied(email: &str, reason: &str) -> String {
    layout("Access denied", Some(email), &format!(r#"<div class="card"><p>{}</p></div>"#, esc(reason)))
}

pub fn admin_home(rows: &[Staff], filter: &str, q: &str, msg: Option<&str>, ok: bool, email: &str) -> String {
    let mut filters = String::new();
    for f in ["All", "Staff", "Internship", "Active", "Disabled", "Exited"] {
        let label = if f == "Internship" { "Interns" } else { f };
        let sel = if f == filter { " selected" } else { "" };
        filters.push_str(&format!(r#"<option value="{f}"{sel}>{label}</option>"#));
    }
    let mut trs = String::new();
    for r in rows {
        trs.push_str(&format!(
            r#"<tr class="clickable" onclick="location.href='/staff/{id}'"><td>{id}</td><td>{name}</td><td>{email}</td><td>{pos}</td><td>{dept}</td><td><span class="badge">{status}</span></td></tr>"#,
            id = esc(&r.id),
            name = esc(&r.name),
            email = esc(&r.email),
            pos = esc(&r.position),
            dept = esc(&r.department),
            status = esc(&r.status),
        ));
    }
    if rows.is_empty() {
        trs.push_str(r#"<tr><td colspan="6" class="muted">No records</td></tr>"#);
    }
    let body = format!(
        r#"{flash}
<div class="card">
  <form method="get" action="/" class="grid">
    <input name="q" placeholder="Search name, email or ID" value="{q}">
    <div><select name="filter" onchange="this.form.submit()">{filters}</select>
    <noscript><button>Apply</button></noscript></div>
  </form>
  <a class="button" href="/staff/new">+ New staff / intern</a>
</div>
<div class="card"><table><thead><tr><th>ID</th><th>Name</th><th>Email</th><th>Position</th><th>Department</th><th>Status</th></tr></thead><tbody>{trs}</tbody></table></div>"#,
        flash = flash(msg, ok),
        q = esc(q),
    );
    layout("AMDG Staff Portal", Some(email), &body)
}

pub fn staff_home(s: &Staff, msg: Option<&str>, ok: bool, email: &str) -> String {
    let card = if s.card_id.is_empty() {
        r#"<p class="muted">Your ID card has not been generated yet.</p>"#.to_string()
    } else {
        format!(r#"<a class="button" href="/staff/{}/card" target="_blank">Open my ID card (PDF)</a>"#, esc(&s.id))
    };
    let body = format!(
        r#"{flash}<div class="card"><h2>My profile</h2><div class="grid"><div>
<img class="photo" src="/staff/{id}/photo" alt="Profile photo"></div><div><h3>{name}</h3>{table}</div></div>
<div style="margin-top:16px">{card}</div></div>"#,
        flash = flash(msg, ok),
        id = esc(&s.id),
        name = esc(&s.name),
        table = info_table(s),
    );
    layout("My profile", Some(email), &body)
}

fn info_table(s: &Staff) -> String {
    let rows = [
        ("ID", &s.id),
        ("Position", &s.position),
        ("Role", &s.role),
        ("Department", &s.department),
        ("Email", &s.email),
        ("Mobile", &s.mobile),
        ("Address", &s.address),
        ("Joined", &s.join_date),
        ("Status", &s.status),
        ("Exit date", &s.exit_date),
        ("Exit reason", &s.exit_reason),
        ("Admin notes", &s.notes),
    ];
    let mut out = String::from("<table><tbody>");
    for (k, v) in rows {
        let v = if v.is_empty() { "—" } else { v.as_str() };
        out.push_str(&format!(r#"<tr><th class="label">{k}</th><td>{}</td></tr>"#, esc(v)));
    }
    out.push_str("</tbody></table>");
    out
}

pub fn staff_detail(s: &Staff, msg: Option<&str>, ok: bool, email: &str) -> String {
    let id = esc(&s.id);
    let card_link = if s.card_id.is_empty() {
        String::new()
    } else {
        format!(r#"<a class="button secondary" href="/staff/{id}/card" target="_blank">Open current ID card</a>"#)
    };
    let access = if s.status == "Active" {
        format!(
            r#"<form method="post" action="/staff/{id}/status" style="display:inline"><input type="hidden" name="status" value="Disabled"><button class="danger">Disable access</button></form>"#
        )
    } else {
        format!(
            r#"<form method="post" action="/staff/{id}/status" style="display:inline"><input type="hidden" name="status" value="Active"><button>Reactivate</button></form>"#
        )
    };
    let exit = if s.status == "Exited" {
        String::new()
    } else {
        format!(
            r#"<form method="post" action="/staff/{id}/status" class="grid" style="margin-top:12px">
<input type="hidden" name="status" value="Exited">
<label>Exit date<input type="date" name="exit_date" required></label>
<label>Reason for exit (optional)<input name="reason"></label>
<div><button class="danger">Record exit</button></div></form>"#
        )
    };
    let body = format!(
        r#"{flash}<div class="card"><p><a href="/">&larr; Back to list</a></p>
<div class="grid"><div>
  <img class="photo" src="/staff/{id}/photo?v={v}" alt="">
  <form method="post" action="/staff/{id}/photo" enctype="multipart/form-data">
    <label>Replace photo (JPG)<input type="file" name="photo" accept="image/jpeg,image/png"></label>
    <button>Upload photo</button>
  </form>
</div><div>
  <h3>{name} <span class="badge">{status}</span></h3>{table}
</div></div>
<h4>Actions</h4>
<div class="row">
  <a class="button secondary" href="/staff/{id}/edit">Edit details</a>
  <form method="post" action="/staff/{id}/card" style="display:inline"><button {card_disabled}>Regenerate ID card</button></form>
  {card_link}
</div>
<h4>Access</h4>
<div class="row">{access}</div>
{exit}
</div>"#,
        flash = flash(msg, ok),
        v = esc(&s.updated_at),
        name = esc(&s.name),
        status = esc(&s.status),
        table = info_table(s),
        card_disabled = if s.status == "Active" { "" } else { "disabled" },
    );
    layout(&s.name, Some(email), &body)
}

pub fn staff_form(existing: Option<&Staff>, msg: Option<&str>, ok: bool, email: &str) -> String {
    let s = existing.cloned().unwrap_or_default();
    let is_new = existing.is_none();
    let mut pos_opts = String::new();
    for p in POSITIONS {
        let sel = if p == s.position || (is_new && p == "Staff") { " selected" } else { "" };
        pos_opts.push_str(&format!(r#"<option value="{p}"{sel}>{p}</option>"#));
    }
    let action = if is_new { "/staff".to_string() } else { format!("/staff/{}", esc(&s.id)) };
    let title = if is_new { "New staff / intern".to_string() } else { format!("Edit {}", esc(&s.id)) };
    let hidden_id = if is_new { String::new() } else { format!(r#"<input type="hidden" name="id" value="{}">"#, esc(&s.id)) };
    let body = format!(
        r#"{flash}<div class="card"><h2>{title}</h2>
<form method="post" action="{action}">
{hidden_id}
<div class="grid">
<label>Full name<input name="name" required value="{name}"></label>
<label>Login email (Google Workspace)<input name="email" type="email" required value="{email_v}"></label>
<label>Mobile number<input name="mobile" value="{mobile}"></label>
<label>Join date<input name="join_date" type="date" required value="{join}"></label>
<label>Position<select name="position">{pos_opts}</select></label>
<label>Role / designation<input name="role" value="{role}"></label>
<label>Department<input name="department" value="{dept}"></label>
<label>{pw_label}<input name="password" type="password" autocomplete="new-password" {pw_required} minlength="8" placeholder="{pw_placeholder}"></label>
</div>
<label>Full residential address<textarea name="address" rows="2">{address}</textarea></label>
<label>Admin notes<textarea name="notes" rows="2">{notes}</textarea></label>
<div class="row"><button>Save</button><a class="button secondary" href="{back}">Cancel</a></div>
</form></div>"#,
        flash = flash(msg, ok),
        name = esc(&s.name),
        email_v = esc(&s.email),
        mobile = esc(&s.mobile),
        join = esc(&s.join_date),
        role = esc(&s.role),
        dept = esc(&s.department),
        address = esc(&s.address),
        notes = esc(&s.notes),
        back = if is_new { "/".to_string() } else { format!("/staff/{}", esc(&s.id)) },
        pw_label = if is_new { "Sign-in password (min. 8 characters)" } else { "Reset sign-in password" },
        pw_required = if is_new { "required" } else { "" },
        pw_placeholder = if is_new { "Staff member uses this to sign in" } else { "Leave blank to keep the current password" },
    );
    layout(&title, Some(email), &body)
}

pub fn status_options() -> Vec<&'static str> {
    STATUSES.to_vec()
}
