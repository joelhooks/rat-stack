export const stylesheet = `
:root {
  --ink:#141416;
  --muted:#606067;
  --rule:#e3e3e6;
  --accent:#ff1493;
  color:var(--ink);
  background:#fff;
  font:16px/1.45 "Geist", -apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif;
  font-synthesis:none;
  -webkit-text-size-adjust:100%;
}
* { box-sizing:border-box }
body { margin:0 auto; padding:0 36px 64px; max-width:1100px }
h1,h2,h3,p { margin:0 }
a { color:inherit; text-decoration:none }
a:hover { text-decoration:underline; text-underline-offset:.17em }
:focus-visible { outline:3px solid var(--accent); outline-offset:4px }
.skip { position:absolute; left:12px; top:-5em; padding:10px; background:white }
.skip:focus { top:10px }
header { display:flex; align-items:center; gap:28px; padding:32px 0 20px; border-bottom:2px solid }
h1 { margin-right:auto; font-weight:500; font-size:32px; line-height:1; letter-spacing:-.055em }
h1 span { font:normal 1.24em/1 "Geist Pixel","Geist",Arial,sans-serif; letter-spacing:-.035em }
h1 a:hover { text-decoration:none }
footer,.feed { font-size:14px; letter-spacing:-.01em }
footer { display:flex; flex-wrap:wrap; align-items:baseline; justify-content:space-between; margin-top:24px; color:var(--muted); gap:6px }
.feed { display:inline-flex; gap:7px; align-items:center; font-weight:550; padding:8px 0 }
.columns { display:grid; grid-template-columns:minmax(0,1fr) 212px; gap:8% }
.formats { display:flex; gap:29px; border-bottom:1px solid var(--rule) }
.formats a { padding:20px 0 17px; font-size:15px; font-weight:500; color:var(--muted); letter-spacing:-.02em }
.formats a[aria-current] { margin-bottom:-1px; border-bottom:2px solid; color:var(--ink); font-weight:650 }
.formats a:hover { color:var(--ink); text-decoration:none }
details { display:none }
.day { display:grid; grid-template-columns:92px minmax(0,1fr); gap:10px; padding:17px 0 18px; border-bottom:1px solid var(--rule) }
.day h2 { padding-top:4px; font-weight:500; font-size:14px; color:var(--muted); font-variant-numeric:tabular-nums; letter-spacing:-.01em }
.day h2 span { display:block }
article + article { margin-top:17px }
h3 { font-size:20px; line-height:1.3; font-weight:590; letter-spacing:-.026em; text-wrap:pretty; overflow-wrap:anywhere }
article p { font-size:14px; letter-spacing:-.01em; color:var(--muted); margin-top:3px }
aside { padding-top:20px }
aside nav + nav { margin-top:34px }
nav h2 { font-size:15px; font-weight:640; letter-spacing:-.015em; padding-bottom:17px; border-bottom:1px solid var(--rule); margin-bottom:9px }
nav:not(.formats) a { display:flex; justify-content:space-between; gap:8px; font-size:15px; letter-spacing:-.015em; padding:6px 0; overflow-wrap:anywhere }
nav:not(.formats) a[aria-current] { font-weight:650; text-decoration:underline; text-underline-offset:3px }
.sample { color:var(--ink); font-weight:500 }
.selection { display:flex; align-items:center; justify-content:space-between; margin-top:24px; gap:16px }
.selection h2 { font-size:23px; letter-spacing:-.045em }
.selection a,.back { color:var(--muted); font-size:14px; text-decoration:underline; text-underline-offset:3px }
.back { display:inline-block }
.issue { padding-top:24px; font-size:14px; letter-spacing:-.015em; color:var(--muted) }
.lead { padding:11px 0 26px; border-bottom:2px solid }
.lead h2 { font-size:40px; line-height:1.08; letter-spacing:-.048em; font-weight:650; text-wrap:balance; overflow-wrap:anywhere }
.take { color:var(--ink); font-size:17px; line-height:1.46; letter-spacing:-.014em; margin:5px 0 7px; text-wrap:pretty; overflow-wrap:anywhere }
.lead .take { font-size:20px; line-height:1.44; letter-spacing:-.022em; margin:15px 0 12px }
.take code { display:inline-block; max-width:100%; font: .9em/1.25 ui-monospace,"SFMono-Regular",Consolas,monospace; letter-spacing:-.035em; vertical-align:baseline }
.picks h2,.notes h2 { font-size:16px; font-weight:660; letter-spacing:-.022em; padding:20px 0 3px }
.pick { padding:15px 0 17px; border-bottom:1px solid var(--rule) }
.pick + .pick,.shipping + .shipping { margin:0 }
.pick h3 { font-size:22px; font-weight:610; line-height:1.2 }
.notes { border-top:1px solid }
.notes h2 { padding-bottom:12px }
.shipping { display:grid; grid-template-columns:minmax(145px,29%) 1fr; gap:0 20px; align-items:baseline; padding:12px 0; border-bottom:1px solid var(--rule) }
.shipping h3 { font-size:16px }
.shipping .take { grid-column:2; grid-row:1 / span 2; align-self:start; margin:0; font-size:16px }
.shipping p:last-child { grid-column:1; font-size:13px; line-height:1.35 }
@media (max-width:820px) {
  body { padding-inline:24px }
  .columns { display:block }
  aside { display:none }
  details { display:block; border-bottom:1px solid var(--rule) }
  summary { display:flex; justify-content:space-between; align-items:center; font-size:14px; cursor:pointer; padding:12px 0; font-weight:520; list-style:none }
  summary::-webkit-details-marker { display:none }
  summary:after { content:""; width:7px; height:7px; border:solid currentColor; border-width:0 1.5px 1.5px 0; margin:0 3px 4px; transform:rotate(45deg) }
  details[open] summary:after { margin:4px 3px 0; transform:rotate(225deg) }
  details div { display:grid; grid-template-columns:1fr 1fr; gap:28px; padding:10px 0 16px }
  nav h2 { padding-bottom:6px }
  nav:not(.formats) a { min-height:40px; align-items:center }
}
@media (max-width:560px) {
  body { padding:0 19px 36px }
  header { padding:21px 0 15px; gap:10px }
  h1 { font-size:27px }
  .formats { column-gap:5px; justify-content:space-between; flex-wrap:wrap }
  .formats a { font-size:14px; padding:15px 0 13px }
  .day { display:block; padding:13px 0 14px }
  .day h2 { font-size:13px; padding:0; margin-bottom:5px }
  .day h2 span { display:inline }
  .day h2 span::before { content:"· " }
  h3 { font-size:18px }
  article + article { margin-top:14px }
  article p { margin-top:3px; font-size:14px }
  .selection { margin-top:18px }
  details div { gap:18px }
  nav:not(.formats) a { font-size:14px }
  .issue { padding-top:17px; font-size:13px }
  .lead { padding:9px 0 20px }
  .lead h2 { font-size:31px; line-height:1.08 }
  .lead .take { font-size:17px; margin:11px 0 8px }
  .picks h2,.notes h2 { font-size:15px; padding-top:16px }
  .pick h3 { font-size:19px }
  .pick { padding:12px 0 14px }
  .pick .take { font-size:16px; margin:4px 0 6px }
  .shipping { display:block; padding:11px 0 }
  .shipping .take { margin:3px 0 }
}
@media(max-width:360px) {
  .formats a { font-size:13px }
  .lead h2 { font-size:28px }
}
`;
