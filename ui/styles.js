export const CSS = `
.ofm_root{--ease-instrument:cubic-bezier(.16,1,.3,1);--ease-settle:cubic-bezier(.34,1.4,.4,1);--gap:14px;display:flex;flex-direction:column;gap:calc(var(--gap)*1.4);max-width:1080px;font-size:13px;line-height:1.55;color:var(--dsw-alias-label-primary);-webkit-font-smoothing:antialiased}
.ofm_root>*{position:relative;z-index:1}
.ofm_root *{box-sizing:border-box}
.ofm_root ::-webkit-scrollbar{width:10px;height:10px}
.ofm_root ::-webkit-scrollbar-track{background:transparent}
.ofm_root ::-webkit-scrollbar-thumb{background:color-mix(in srgb,var(--dsw-alias-label-tertiary) 32%,transparent);border-radius:99px;border:2.5px solid transparent;background-clip:padding-box}
.ofm_root ::-webkit-scrollbar-thumb:hover{background:color-mix(in srgb,var(--dsw-alias-label-tertiary) 52%,transparent);background-clip:padding-box;border:2.5px solid transparent}
.ofm_root{scrollbar-width:thin;scrollbar-color:color-mix(in srgb,var(--dsw-alias-label-tertiary) 32%,transparent) transparent}
.ofm_root ::selection{background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 24%,transparent)}
.ofm_root :focus-visible{outline:2px solid color-mix(in srgb,var(--dsw-alias-state-business-primary) 78%,transparent);outline-offset:2px;box-shadow:0 0 0 4px color-mix(in srgb,var(--dsw-alias-state-business-primary) 13%,transparent)}
.ofm_hero{position:relative;display:flex;flex-direction:column;gap:14px;padding:22px 24px;border-radius:20px;border:1px solid color-mix(in srgb,var(--dsw-alias-border-l2) 78%,transparent);background:linear-gradient(165deg,color-mix(in srgb,var(--dsw-alias-bg-layer-3) 88%,transparent),color-mix(in srgb,var(--dsw-alias-bg-layer-1) 82%,transparent));overflow:hidden}
.ofm_hero::before{content:"";position:absolute;inset:0;pointer-events:none;background:radial-gradient(120% 150% at 12% -20%,color-mix(in srgb,var(--dsw-alias-state-business-primary) 13%,transparent),transparent 58%),radial-gradient(90% 120% at 88% 130%,color-mix(in srgb,var(--dsw-alias-state-success-primary) 7%,transparent),transparent 60%)}
.ofm_hero>*{position:relative}
.ofm_pagehead{display:flex;align-items:flex-end;gap:14px;flex-wrap:wrap}
.ofm_pagetitle{display:flex;flex-direction:column;gap:6px;min-width:0}
.ofm_pagetitle h2{margin:0;font-size:23px;font-weight:760;letter-spacing:-.6px;line-height:1.2;background:linear-gradient(120deg,var(--dsw-alias-label-primary) 20%,color-mix(in srgb,var(--dsw-alias-label-primary) 55%,var(--dsw-alias-state-business-primary)));-webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent}
.ofm_pagesub{margin:0;font-size:12.5px;color:var(--dsw-alias-label-secondary);max-width:70ch}
.ofm_pagehead .ofm_pills{margin-left:auto}
.ofm_pills{display:flex;gap:6px;flex-wrap:wrap;margin-left:auto}
.ofm_pill{display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);background:color-mix(in srgb,var(--dsw-alias-bg-layer-2) 78%,transparent);box-shadow:inset 0 1px 0 rgb(255 255 255 / 4%);font-size:11.5px;color:var(--dsw-alias-label-secondary);white-space:nowrap;transition:border-color .16s ease,color .16s ease}
.ofm_pill.strong{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l2)}
.ofm_dot{width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-label-tertiary);flex:none}
.ofm_dot.ok{background:var(--dsw-alias-state-success-primary);box-shadow:0 0 0 3px color-mix(in srgb,var(--dsw-alias-state-success-primary) 18%,transparent)}
.ofm_dot.warn{background:var(--dsw-alias-state-warning-primary,#f0a441);box-shadow:0 0 0 3px color-mix(in srgb,var(--dsw-alias-state-warning-primary,#f0a441) 18%,transparent)}
.ofm_dot.err{background:var(--dsw-alias-state-error-primary);box-shadow:0 0 0 3px color-mix(in srgb,var(--dsw-alias-state-error-primary) 18%,transparent)}
.ofm_badge{margin-left:auto;font-size:10.5px;font-weight:600;padding:2px 8px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 60%,transparent);white-space:nowrap}
.ofm_badge.available{color:var(--dsw-alias-state-success-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 45%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 10%,transparent)}
.ofm_badge.region-blocked{color:var(--dsw-alias-state-warning-primary,#f0a441);border-color:color-mix(in srgb,var(--dsw-alias-state-warning-primary,#f0a441) 45%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-warning-primary,#f0a441) 10%,transparent)}
.ofm_badge.throttled,.ofm_badge.unavailable{color:var(--dsw-alias-state-error-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 45%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 10%,transparent)}
.ofm_badge.unknown{color:var(--dsw-alias-label-tertiary)}
.ofm_id{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ofm_note{font-size:11px;color:var(--dsw-alias-label-tertiary);line-height:1.5}
.ofm_channote{max-width:76ch;padding:8px 10px;border-radius:10px;border:1px solid var(--dsw-alias-border-l2);background:color-mix(in srgb,var(--dsw-alias-bg-layer-2) 70%,transparent)}
.ofm_row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.ofm_btn{font:inherit;font-size:12px;font-weight:580;padding:6px 14px;border-radius:9px;border:1px solid var(--dsw-alias-border-l2);background:color-mix(in srgb,var(--dsw-alias-bg-layer-3) 84%,transparent);box-shadow:inset 0 1px 0 rgb(255 255 255 / 5%),0 1px 2px rgb(0 0 0 / 6%);color:var(--dsw-alias-label-primary);cursor:pointer;transition:transform .18s var(--ease-instrument),border-color .2s var(--ease-instrument),background .2s var(--ease-instrument),box-shadow .22s var(--ease-instrument),opacity .16s ease}
.ofm_btn:hover:not(:disabled){border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 62%,var(--dsw-alias-border-l2));background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 7%,var(--dsw-alias-bg-layer-3));transform:translateY(-1px);box-shadow:inset 0 1px 0 rgb(255 255 255 / 7%),0 3px 8px rgb(0 0 0 / 9%)}
.ofm_btn:active:not(:disabled){transform:scale(.985);transition-duration:.1s;box-shadow:inset 0 1px 0 rgb(255 255 255 / 4%)}
.ofm_btn:disabled{opacity:.45;cursor:default;box-shadow:none;transform:none}
.ofm_btn.primary{background:linear-gradient(180deg,color-mix(in srgb,var(--dsw-alias-state-business-primary) 88%,#fff),var(--dsw-alias-state-business-primary));border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 82%,#000);color:var(--dsw-alias-label-on-accent,#fff);box-shadow:inset 0 1px 0 rgb(255 255 255 / 18%),0 2px 8px color-mix(in srgb,var(--dsw-alias-state-business-primary) 32%,transparent)}
.ofm_btn.primary:hover:not(:disabled){background:linear-gradient(180deg,var(--dsw-alias-state-business-primary),color-mix(in srgb,var(--dsw-alias-state-business-primary) 88%,#000));border-color:var(--dsw-alias-state-business-primary);box-shadow:inset 0 1px 0 rgb(255 255 255 / 20%),0 4px 14px color-mix(in srgb,var(--dsw-alias-state-business-primary) 42%,transparent)}
.ofm_btn.ghost{background:transparent;box-shadow:none;border-color:transparent;color:var(--dsw-alias-label-secondary)}
.ofm_btn.ghost:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 80%,transparent);border-color:var(--dsw-alias-border-l1);color:var(--dsw-alias-label-primary)}
.ofm_minibtn{font:inherit;font-size:11px;font-weight:540;padding:3px 9px;border-radius:8px;border:1px solid color-mix(in srgb,var(--dsw-alias-border-l2) 85%,transparent);background:color-mix(in srgb,var(--dsw-alias-bg-layer-3) 70%,transparent);color:var(--dsw-alias-label-secondary);cursor:pointer;transition:transform .12s ease,border-color .16s ease,color .16s ease,background .16s ease,opacity .16s ease}
.ofm_minibtn:hover:not(:disabled){border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 60%,transparent);color:var(--dsw-alias-label-primary);background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 7%,transparent);transform:translateY(-1px)}
.ofm_minibtn:active:not(:disabled){transform:scale(.96)}
.ofm_minibtn:disabled{opacity:.45;cursor:default;transform:none}
.ofm_minibtn.danger:hover:not(:disabled){border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 60%,transparent);color:var(--dsw-alias-state-error-primary);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 7%,transparent)}
.ofm_input{font:inherit;font-size:12px;padding:6px 10px;border-radius:9px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);box-shadow:inset 0 1px 2px rgb(0 0 0 / 5%);color:var(--dsw-alias-label-primary);min-width:0;width:100%;transition:border-color .16s ease,box-shadow .16s ease}
.ofm_input::placeholder{color:var(--dsw-alias-label-tertiary)}
.ofm_input:hover{border-color:color-mix(in srgb,var(--dsw-alias-border-l2) 60%,var(--dsw-alias-label-tertiary))}
.ofm_input:focus{outline:none;border-color:var(--dsw-alias-state-business-primary);box-shadow:0 0 0 3px color-mix(in srgb,var(--dsw-alias-state-business-primary) 20%,transparent)}
.ofm_switch{display:inline-flex;align-items:center;gap:9px;cursor:pointer;user-select:none;-webkit-tap-highlight-color:transparent;appearance:none;background:transparent;border:0;padding:0;font:inherit;color:inherit}
.ofm_switch i{width:36px;height:20px;border-radius:999px;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);box-shadow:inset 0 1px 3px rgb(0 0 0 / 8%);position:relative;transition:background .2s ease,border-color .2s ease,box-shadow .2s ease;flex:none}
.ofm_switch:hover i{filter:brightness(1.05)}
.ofm_switch[aria-checked="true"]:hover i{filter:brightness(1.08)}
.ofm_switch i::after{content:"";position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:var(--dsw-alias-label-secondary);box-shadow:0 1px 3px rgb(0 0 0 / 22%);transition:transform .26s cubic-bezier(.34,1.3,.64,1),background .2s ease,width .16s ease}
.ofm_switch:active i::after{width:17px}
.ofm_switch[aria-checked="true"] i{background:var(--dsw-alias-state-business-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 85%,#000);box-shadow:inset 0 1px 3px rgb(0 0 0 / 12%)}
.ofm_switch[aria-checked="true"] i::after{transform:translateX(16px);background:#fff}
.ofm_switch[aria-checked="true"]:active i::after{transform:translateX(13px)}
.ofm_switch:focus-visible i{box-shadow:0 0 0 3px color-mix(in srgb,var(--dsw-alias-state-business-primary) 22%,transparent)}
.ofm_mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;padding:7px 10px;border-radius:9px;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);overflow-x:auto;white-space:pre;color:var(--dsw-alias-label-secondary)}
.ofm_callout{display:flex;gap:9px;padding:10px 12px;border-radius:11px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-warning-primary,#f0a441) 45%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-warning-primary,#f0a441) 9%,transparent);font-size:11.5px;line-height:1.5;color:var(--dsw-alias-label-primary)}
.ofm_error{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 45%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 9%,transparent)}
.ofm_scrim{position:fixed;inset:0;z-index:1000;display:flex;align-items:center;justify-content:center;padding:24px;box-sizing:border-box;background:var(--dsw-alias-bg-mask-1, rgb(0 0 0 / 32%));backdrop-filter:var(--dsw-mask-blur, blur(8px)) saturate(140%);-webkit-backdrop-filter:var(--dsw-mask-blur, blur(8px)) saturate(140%);animation:ofm-fadein .24s ease}
@keyframes ofm-fadein{from{opacity:0}to{opacity:1}}
@keyframes ofm-popin{from{opacity:0;transform:translateY(16px) scale(.965)}to{opacity:1;transform:none}}
.ofm_toasts{position:fixed;right:18px;bottom:18px;z-index:1200;display:flex;flex-direction:column;gap:10px;max-width:min(380px,calc(100vw - 36px));font-family:inherit}
.ofm_toast{position:relative;display:flex;flex-direction:column;gap:6px;padding:12px 14px 12px 16px;border-radius:13px;border:1px solid var(--dsw-alias-border-l2);background:color-mix(in srgb,var(--dsw-alias-bg-layer-2) 94%,transparent);backdrop-filter:blur(14px) saturate(150%);-webkit-backdrop-filter:blur(14px) saturate(150%);box-shadow:inset 0 1px 0 rgb(255 255 255 / 7%),0 14px 40px rgb(0 0 0 / 26%);font-size:12.5px;line-height:1.5;color:var(--dsw-alias-label-primary);animation:ofm-toast-rise .32s cubic-bezier(.16,1,.3,1);overflow:hidden}
.ofm_toast{transform-origin:bottom right;will-change:transform}
.ofm_toast::before{content:"";position:absolute;left:0;top:0;bottom:0;width:3px;background:var(--dsw-alias-state-business-primary)}
.ofm_toast.warn::before{background:var(--dsw-alias-state-warning-primary,#f0a441)}
.ofm_toast.urgent::before{background:var(--dsw-alias-state-error-primary)}
.ofm_toast.warn{border-color:color-mix(in srgb,var(--dsw-alias-state-warning-primary,#f0a441) 42%,var(--dsw-alias-border-l2))}
.ofm_toast.urgent{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 42%,var(--dsw-alias-border-l2))}
.ofm_toast .ofm_toasttitle{font-weight:660;font-size:12.5px;display:flex;align-items:center;gap:7px}
.ofm_toast .ofm_toastbody{color:var(--dsw-alias-label-secondary);max-height:180px;overflow:auto;overflow-wrap:anywhere}
.ofm_toast .ofm_toastbody p{margin:0 0 5px}
.ofm_toast .ofm_toastbody p:last-child{margin-bottom:0}
.ofm_toast .ofm_toastbody img{max-width:100%}
.ofm_toastactions{display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end}
.ofm_toastclose{margin-left:auto;background:transparent;border:0;color:var(--dsw-alias-label-tertiary);cursor:pointer;font:inherit;font-size:13px;padding:0 2px;transition:color .14s ease}
.ofm_toastclose:hover{color:var(--dsw-alias-label-primary)}
@keyframes ofm-toast-rise{from{opacity:0;transform:translateY(14px) scale(.97)}to{opacity:1;transform:none}}
.ofm_modal{width:min(520px,92vw);max-height:min(80vh,600px);border-radius:18px;border:1px solid var(--dsw-alias-border-l2);background:color-mix(in srgb,var(--dsw-alias-bg-layer-2) 95%,transparent);box-shadow:inset 0 1px 0 rgb(255 255 255 / 8%),0 28px 80px rgb(0 0 0 / 42%);display:flex;flex-direction:column;overflow:hidden;animation:ofm-popin .34s cubic-bezier(.16,1,.3,1)}
.ofm_modalhead{padding:17px 20px 11px;display:flex;align-items:center;gap:10px;font-size:15px;font-weight:720;letter-spacing:-.2px}
.ofm_modalbody{padding:4px 20px 16px;overflow:auto;font-size:12.5px;line-height:1.7;color:var(--dsw-alias-label-secondary)}
.ofm_modalbody p{margin:0 0 6px}
.ofm_modalfoot{display:flex;justify-content:flex-end;gap:8px;padding:12px 20px;border-top:1px solid var(--dsw-alias-border-l1);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 72%,transparent)}
@media (max-width:720px){
.ofm_pills{margin-left:0;width:100%}
}
.ofm_shell{position:relative;display:flex;flex-direction:column;gap:18px;max-width:1120px;isolation:isolate}
.ofm_aurora{position:fixed;inset:0;z-index:-1;pointer-events:none;overflow:hidden}
.ofm_aurora i{position:absolute;display:block;border-radius:50%;filter:blur(70px);opacity:.42;animation:ofmdrift 44s ease-in-out infinite alternate}
.ofm_aurora i:nth-child(1){width:46vw;height:46vw;left:-12vw;top:-14vw;background:radial-gradient(circle,color-mix(in srgb,var(--dsw-alias-state-business-primary) 62%,transparent),transparent 68%)}
.ofm_aurora i:nth-child(2){width:38vw;height:38vw;right:-10vw;top:4vh;background:radial-gradient(circle,rgba(62,207,160,.42),transparent 70%);animation-duration:56s;animation-delay:-12s}
.ofm_aurora i:nth-child(3){width:42vw;height:42vw;left:22vw;bottom:-18vw;background:radial-gradient(circle,rgba(227,106,166,.34),transparent 70%);animation-duration:64s;animation-delay:-26s}
@keyframes ofmdrift{0%{transform:translate3d(0,0,0) scale(1)}50%{transform:translate3d(3vw,2vh,0) scale(1.09)}100%{transform:translate3d(-3vw,-2vh,0) scale(.96)}}
.ofm_page{display:flex;flex-direction:column;gap:20px;animation:ofmpagein .4s cubic-bezier(.16,1,.3,1)}
@keyframes ofmpagein{from{opacity:0;transform:translateY(12px)}to{opacity:1;transform:none}}
.ofm_glass{background:color-mix(in srgb,var(--dsw-alias-bg-layer-2) 68%,transparent);backdrop-filter:blur(16px) saturate(150%);-webkit-backdrop-filter:blur(16px) saturate(150%);border:1px solid color-mix(in srgb,var(--dsw-alias-border-l2) 78%,transparent);box-shadow:inset 0 1px 0 rgb(255 255 255 / 6%),0 12px 34px rgb(0 0 0 / 9%)}
.ofm_root .ofm_hero,.ofm_root .ofm_modal{background:color-mix(in srgb,var(--dsw-alias-bg-layer-2) 70%,transparent);backdrop-filter:blur(18px) saturate(155%);-webkit-backdrop-filter:blur(18px) saturate(155%);box-shadow:inset 0 1px 0 rgb(255 255 255 / 7%),0 14px 40px rgb(0 0 0 / 10%)}
.ofm_chanwrap{display:grid;grid-template-columns:repeat(auto-fill,minmax(330px,1fr));gap:14px}
.ofm_chan{position:relative;display:flex;flex-direction:column;gap:12px;padding:16px 17px 15px;border-radius:16px;border:1px solid var(--dsw-alias-border-l2);background:color-mix(in srgb,var(--dsw-alias-bg-layer-3) 78%,transparent);box-shadow:inset 0 1px 0 rgb(255 255 255 / 5%),0 1px 2px rgb(0 0 0 / 5%);overflow:hidden;transition:transform .22s cubic-bezier(.32,.72,0,1),box-shadow .24s ease,border-color .2s ease}
.ofm_chan::before{content:"";position:absolute;left:0;right:0;top:0;height:2px;background:linear-gradient(90deg,var(--chan-accent,var(--dsw-alias-state-business-primary)),transparent 78%);opacity:.95}
.ofm_chan:hover{transform:translateY(-3px);box-shadow:inset 0 1px 0 rgb(255 255 255 / 8%),0 18px 40px rgb(0 0 0 / 15%);border-color:color-mix(in srgb,var(--chan-accent,var(--dsw-alias-state-business-primary)) 55%,transparent)}
.ofm_chan.off{opacity:1;border-style:dashed;border-color:color-mix(in srgb,var(--dsw-alias-label-tertiary) 42%,transparent)}
.ofm_chanhead{display:flex;align-items:center;gap:11px}
.ofm_chanid{display:flex;flex-direction:column;gap:2px;min-width:0}
.ofm_chanid b{font-size:14px;font-weight:700;letter-spacing:-.2px}
.ofm_chanid span{font-size:11px;color:var(--dsw-alias-label-tertiary)}
.ofm_chanstate{margin-left:auto;display:inline-flex;align-items:center;gap:6px;font-size:11px;color:var(--dsw-alias-label-secondary);padding:3px 10px;border-radius:999px;border:1px solid color-mix(in srgb,var(--dsw-alias-border-l1) 90%,transparent);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 70%,transparent);white-space:nowrap}
.ofm_chanmeta{display:flex;gap:14px;flex-wrap:wrap;font-size:11.5px;color:var(--dsw-alias-label-tertiary)}
.ofm_chanmeta b{color:var(--dsw-alias-label-secondary);font-weight:650;font-variant-numeric:tabular-nums}
.ofm_chanacts{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.ofm_apikey{margin-top:2px;padding-top:12px;border-top:1px solid var(--dsw-alias-border-l1)}
.ofm_apikeybox{display:flex;flex-direction:column;gap:8px;margin-top:8px;padding:11px 12px;border-radius:12px;border:1px solid var(--dsw-alias-border-l2);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 60%,transparent)}
.ofm_apikeyhead{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--dsw-alias-label-secondary)}
.ofm_apikeyhead b{color:var(--dsw-alias-label-primary);font-weight:700}
.ofm_apikeyhint{margin:0}
.ofm_apikeyrow{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.ofm_apikeyrow .ofm_input{flex:1 1 190px;min-width:150px}
.ofm_daily{margin-top:2px;padding-top:12px;border-top:1px solid var(--dsw-alias-border-l1)}
.ofm_dailybox{display:flex;flex-direction:column;gap:8px;padding:11px 12px;border-radius:12px;border:1px solid var(--dsw-alias-border-l2);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 60%,transparent)}
.ofm_dailyhead{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px;color:var(--dsw-alias-label-secondary)}
.ofm_dailyhead b{color:var(--dsw-alias-label-primary);font-weight:700}
.ofm_dailystate{font-variant-numeric:tabular-nums}
.ofm_dailyrow{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.ofm_chanclose{flex:none;width:24px;height:24px;display:grid;place-items:center;border-radius:8px;border:1px solid transparent;background:transparent;color:var(--dsw-alias-label-tertiary);font-size:15px;line-height:1;cursor:pointer;transition:background .15s ease,color .15s ease,border-color .15s ease}
.ofm_chanclose:hover{color:var(--dsw-alias-state-error-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 42%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 12%,transparent)}
.ofm_addzone{display:flex;flex-direction:column;gap:9px;align-items:center;padding:4px 0 2px}
.ofm_addbtn{border-style:dashed!important}
.ofm_addlist{display:flex;gap:8px;flex-wrap:wrap;justify-content:center;padding:10px;border-radius:13px;border:1px dashed color-mix(in srgb,var(--dsw-alias-border-l2) 90%,transparent);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 55%,transparent)}
.ofm_addchip{display:inline-flex;flex-direction:column;gap:1px;align-items:flex-start;padding:6px 11px;border-radius:10px;border:1px solid color-mix(in srgb,var(--dsw-alias-border-l2) 90%,transparent);background:color-mix(in srgb,var(--dsw-alias-bg-layer-2) 80%,transparent);cursor:pointer;font-size:12px;color:var(--dsw-alias-label-secondary);transition:border-color .15s ease,transform .15s ease}
.ofm_addchip:hover{border-color:var(--chan-accent,var(--dsw-alias-state-business-primary));transform:translateY(-1px)}
.ofm_addchip b{font-size:12.5px;color:var(--dsw-alias-label-primary)}
.ofm_addchip span{font-size:10.5px;color:var(--dsw-alias-label-tertiary)}
.ofm_addchip.unlinked{border-style:dashed}
.ofm_addchip.unlinked b::before{content:'';display:inline-block;width:5px;height:5px;margin-right:5px;border-radius:50%;background:var(--chan-accent,var(--dsw-alias-state-business-primary));vertical-align:middle}
.ofm_acctlist{display:flex;flex-direction:column;gap:6px}
.ofm_acct{display:flex;align-items:center;flex-wrap:wrap;gap:9px;padding:7px 10px;border-radius:11px;border:1px solid color-mix(in srgb,var(--dsw-alias-border-l1) 82%,transparent);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 62%,transparent);font-size:12px;transition:border-color .16s ease,background .16s ease}
.ofm_acct:hover{border-color:var(--dsw-alias-border-l2);background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 88%,transparent)}
.ofm_acct.pending{border-style:dashed}
.ofm_acct.current{border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary,#12B886) 46%,transparent)}
.ofm_acctname{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:180px}
.ofm_acctmeta{font-size:10.5px;color:var(--dsw-alias-label-tertiary);white-space:nowrap}
.ofm_balanceerror{flex-basis:100%;overflow-wrap:anywhere;color:var(--dsw-alias-state-error-primary);font-size:11px}
.ofm_acctacts{margin-left:auto;display:flex;gap:5px;flex-wrap:wrap}
.ofm_modellist{display:flex;flex-direction:column;gap:4px;max-height:238px;overflow:auto;padding-right:2px}
.ofm_modelrow{display:flex;align-items:center;gap:8px;padding:5px 8px;border-radius:9px;background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 55%,transparent);font-size:11.5px;transition:background .15s ease}
.ofm_modelrow:hover{background:color-mix(in srgb,var(--dsw-alias-bg-layer-1) 85%,transparent)}
.ofm_modelrow.off{opacity:.5}
.ofm_modelrow .ofm_id{flex:1;min-width:0}
.ofm_tagpill{font-size:10px;font-weight:560;padding:1px 8px;border-radius:999px;border:1px solid color-mix(in srgb,var(--dsw-alias-border-l1) 90%,transparent);color:var(--dsw-alias-label-tertiary);white-space:nowrap}
.ofm_tagpill.free{color:var(--dsw-alias-state-success-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 55%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 8%,transparent)}
.ofm_tagpill.dead{color:var(--dsw-alias-state-error-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 55%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 8%,transparent)}
.ofm_tagpill.authwarn{color:var(--dsw-alias-state-warning-primary,#f0a441);border-color:color-mix(in srgb,var(--dsw-alias-state-warning-primary,#f0a441) 55%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-warning-primary,#f0a441) 12%,transparent)}
.ofm_tagpill.authdanger{color:var(--dsw-alias-state-error-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 60%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 12%,transparent);font-weight:700}
.ofm_chanfold{border-top:1px dashed color-mix(in srgb,var(--dsw-alias-border-l1) 85%,transparent);padding-top:10px;display:flex;flex-direction:column;gap:8px}
.ofm_foldtoggle{display:inline-flex;align-items:center;gap:6px;font-size:11.5px;color:var(--dsw-alias-label-secondary);background:transparent;border:0;cursor:pointer;font-family:inherit;padding:0;transition:color .15s ease}
.ofm_foldtoggle svg{transition:transform .3s cubic-bezier(.32,.72,0,1)}
.ofm_foldtoggle:hover svg{transform:translateY(1px)}
.ofm_foldtoggle:hover{color:var(--dsw-alias-label-primary)}
.ofm_foldtoggle svg{width:10px;height:10px;fill:currentColor;transition:transform .22s ease}
.ofm_foldtoggle[data-open="true"] svg{transform:rotate(90deg)}
.ofm_skel{position:relative;overflow:hidden;border-radius:12px;background:color-mix(in srgb,var(--dsw-alias-bg-layer-2) 60%,transparent);border:1px solid color-mix(in srgb,var(--dsw-alias-border-l1) 60%,transparent);min-height:96px;animation:ofmpulse 1.8s ease-in-out infinite}
.ofm_skel::after{content:"";position:absolute;inset:0;pointer-events:none;background:linear-gradient(100deg,transparent 30%,color-mix(in srgb,var(--dsw-alias-bg-layer-1) 55%,transparent) 50%,transparent 70%);transform:translateX(-100%);animation:ofm-skel-shine 1.8s ease-in-out infinite}
@keyframes ofm-skel-shine{0%{transform:translateX(-100%)}60%,100%{transform:translateX(100%)}}
.ofm_skel::after{content:"";position:absolute;inset:0;background:linear-gradient(100deg,transparent,rgb(255 255 255 / 8%) 42%,transparent 74%);animation:ofmshine 1.5s ease-in-out infinite}
@keyframes ofmshine{from{transform:translateX(-100%)}to{transform:translateX(100%)}}
@keyframes ofmpulse{0%,100%{opacity:1}50%{opacity:.55}}
.ofm_loginbody{display:flex;flex-direction:column;gap:14px}
.ofm_loginstep{display:flex;gap:11px;align-items:flex-start;font-size:12.5px;line-height:1.6;color:var(--dsw-alias-label-secondary)}
.ofm_loginstep b{flex:none;width:21px;height:21px;border-radius:50%;display:grid;place-items:center;font-size:11px;font-weight:650;background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 14%,transparent);border:1px solid color-mix(in srgb,var(--dsw-alias-state-business-primary) 35%,transparent);color:var(--dsw-alias-state-business-primary)}
.ofm_scanline{animation:ofmscan 2.2s ease-in-out infinite}
@keyframes ofmscan{0%,100%{opacity:.35}50%{opacity:.85}}
.ofm_credittotal b{color:var(--dsw-alias-state-success-primary);font-variant-numeric:tabular-nums}
.ofm_creditbadge{display:inline-flex;align-items:center;gap:5px;font-size:10.5px;font-weight:600;padding:2px 9px;border-radius:999px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-warning-primary,#f0a441) 50%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-warning-primary,#f0a441) 9%,transparent);color:var(--dsw-alias-state-warning-primary,#f0a441);white-space:nowrap}
.ofm_creditbadge.current{color:var(--dsw-alias-state-success-primary,#12B886);border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary,#12B886) 50%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#12B886) 9%,transparent)}
.ofm_creditbadge.strong{max-width:100%;white-space:normal;overflow-wrap:anywhere;color:var(--dsw-alias-state-success-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 50%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 9%,transparent)}
.ofm_chan[data-state="on"]::before{background:linear-gradient(90deg,var(--chan-accent,var(--dsw-alias-state-business-primary)),color-mix(in srgb,var(--chan-accent,var(--dsw-alias-state-business-primary)) 30%,transparent));opacity:1}
.ofm_chan[data-state="on"]{border-color:color-mix(in srgb,var(--chan-accent,var(--dsw-alias-state-business-primary)) 34%,var(--dsw-alias-border-l2))}
.ofm_chan[data-state="idle"]::before{background:linear-gradient(90deg,var(--dsw-alias-state-warning-primary,#f0a441),transparent);opacity:.6}
.ofm_chan[data-state="off"]::before{background:linear-gradient(90deg,var(--dsw-alias-label-tertiary),transparent);opacity:.5}
.ofm_btn[aria-busy="true"]{position:relative;color:transparent !important;pointer-events:none}
.ofm_btn[aria-busy="true"]::after{content:"";position:absolute;left:50%;top:50%;width:13px;height:13px;margin:-6.5px 0 0 -6.5px;border-radius:50%;border:2px solid color-mix(in srgb,currentColor 30%,var(--dsw-alias-label-secondary));border-top-color:var(--dsw-alias-label-primary);animation:ofm-btn-spin .7s linear infinite}
@keyframes ofm-btn-spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){
.ofm_root *,.ofm_root *::before,.ofm_root *::after{animation-duration:.01ms !important;animation-iteration-count:1 !important;transition-duration:.01ms !important}
}
.ofm_glass{transition:border-color .22s var(--ease-instrument),box-shadow .26s var(--ease-instrument),transform .22s var(--ease-instrument),background .22s var(--ease-instrument)}
.ofm_glass:hover{border-color:color-mix(in srgb,var(--dsw-alias-border-l2) 92%,var(--dsw-alias-state-business-primary));box-shadow:0 1px 2px rgb(0 0 0 / 5%),0 10px 28px -14px color-mix(in srgb,var(--dsw-alias-state-business-primary) 18%,transparent)}
.ofm_minibtn{transition:transform .14s var(--ease-instrument),border-color .18s var(--ease-instrument),color .18s var(--ease-instrument),background .18s var(--ease-instrument)}
.ofm_minibtn:active:not(:disabled){transform:scale(.98);transition-duration:.09s}
.ofm_root input,.ofm_root select,.ofm_root textarea{transition:border-color .18s var(--ease-instrument),box-shadow .2s var(--ease-instrument),background .18s var(--ease-instrument)}
@media (prefers-reduced-motion:reduce){
.ofm_glass,.ofm_minibtn{transition:none!important}
}
.ofm_root .ofm_btn{position: relative !important;
  overflow: hidden !important;
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 7%) !important;
  transition: transform .16s var(--ease-settle), border-color .2s var(--ease-instrument), background .2s var(--ease-instrument), box-shadow .2s var(--ease-instrument), opacity .16s var(--ease-instrument) !important;}
.ofm_root .ofm_btn::after{content: "" !important;
  position: absolute !important;
  top: 0 !important; bottom: 0 !important;
  left: -60% !important; width: 42% !important;
  background: linear-gradient(100deg, transparent, rgb(255 255 255 / 14%), transparent) !important;
  transform: skewX(-18deg) !important;
  transition: left .5s var(--ease-instrument) !important;
  pointer-events: none !important;}
.ofm_root .ofm_btn:hover:not(:disabled){transform: translateY(-1px) !important;
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 10%) !important;}
.ofm_root .ofm_btn:hover:not(:disabled)::after{left: 118% !important;}
.ofm_root .ofm_btn:active:not(:disabled){transform: scale(.985) !important;
  transition-duration: .09s !important;
  box-shadow: inset 0 2px 5px rgb(0 0 0 / 14%), inset 0 1px 0 rgb(255 255 255 / 3%) !important;}
.ofm_root .ofm_btn.primary{box-shadow: inset 0 1px 0 rgb(255 255 255 / 22%), inset 0 -10px 18px -12px rgb(0 0 0 / 24%) !important;}
.ofm_root .ofm_btn.primary:hover:not(:disabled){box-shadow: inset 0 1px 0 rgb(255 255 255 / 26%), inset 0 -10px 18px -12px rgb(0 0 0 / 18%) !important;}
@media not (prefers-color-scheme: dark){
.ofm_root .ofm_btn{box-shadow: inset 0 1px 0 rgb(255 255 255 / 50%) !important;}
.ofm_root .ofm_btn:hover:not(:disabled){box-shadow: inset 0 1px 0 rgb(255 255 255 / 62%) !important;}
}
@media (prefers-reduced-motion: reduce){
.ofm_root .ofm_btn,.ofm_root .ofm_switch i,.ofm_root .ofm_switch i::after,.ofm_root .ofm_input{transition: border-color .12s ease, background .12s ease, box-shadow .12s ease, opacity .12s ease, color .12s ease !important;}
.ofm_root .ofm_btn:hover:not(:disabled),.ofm_root .ofm_btn:active:not(:disabled){transform: none !important;}
.ofm_root .ofm_switch:active i::after{width: 14px !important;}
.ofm_root .ofm_btn::after{content: none !important;}
.ofm_root .ofm_dot.ok{animation: none !important;
    opacity: 1 !important;}
}
.ofm_root .ofm_input{box-shadow: inset 0 1px 0 rgb(255 255 255 / 6%), inset 0 2px 6px -2px rgb(0 0 0 / 10%) !important;
  transition: border-color .18s var(--ease-instrument), box-shadow .2s var(--ease-instrument), background .18s var(--ease-instrument) !important;}
.ofm_root .ofm_input:hover{border-color: color-mix(in srgb, var(--dsw-alias-border-l2) 55%, var(--dsw-alias-state-business-primary)) !important;}
.ofm_root .ofm_input:focus{border-color: var(--dsw-alias-state-business-primary) !important;
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 6%), inset 0 2px 6px -2px rgb(0 0 0 / 8%), 0 0 0 3px color-mix(in srgb, var(--dsw-alias-state-business-primary) 16%, transparent) !important;}
.ofm_root .ofm_switch i{box-shadow: inset 0 1px 3px rgb(0 0 0 / 10%), inset 0 -1px 0 rgb(255 255 255 / 4%) !important;
  transition: background .22s var(--ease-instrument), border-color .22s var(--ease-instrument), box-shadow .22s var(--ease-instrument) !important;}
.ofm_root .ofm_switch i::after{background: var(--dsw-alias-label-primary) !important;
  box-shadow: 0 1px 3px rgb(0 0 0 / 28%), inset 0 1px 0 rgb(255 255 255 / 20%) !important;
  transition: transform .28s var(--ease-settle), background .2s var(--ease-instrument), width .14s var(--ease-instrument) !important;}
.ofm_root .ofm_switch[aria-checked="true"] i{box-shadow: inset 0 1px 3px rgb(0 0 0 / 14%), inset 0 -1px 0 rgb(255 255 255 / 8%) !important;}
.ofm_root .ofm_switch[aria-checked="true"] i::after{background: var(--dsw-alias-label-on-accent, #fff) !important;}
.ofm_root .ofm_switch:active i::after{width: 17px !important;}
.ofm_root .ofm_pill{box-shadow: inset 0 1px 0 rgb(255 255 255 / 5%) !important;
  transition: border-color .2s var(--ease-instrument), color .2s var(--ease-instrument), background .2s var(--ease-instrument), transform .18s var(--ease-settle) !important;}
.ofm_root .ofm_badge{box-shadow: inset 0 1px 0 rgb(255 255 255 / 6%) !important;
  transition: border-color .2s var(--ease-instrument), color .2s var(--ease-instrument), background .2s var(--ease-instrument) !important;}
@keyframes pl5-dot-breathe{0%,100%{ opacity:1; }
  50%{ opacity:.45; }}
.ofm_root .ofm_dot.ok{animation: pl5-dot-breathe 2.4s cubic-bezier(.4,0,.6,1) infinite !important;}
.ofm_root ::-webkit-scrollbar-thumb{background: color-mix(in srgb, var(--dsw-alias-label-tertiary) 30%, transparent) !important;
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 8%), inset 0 -1px 0 rgb(0 0 0 / 10%) !important;
  transition: background .2s var(--ease-instrument) !important;}
.ofm_root ::-webkit-scrollbar-thumb:hover{background: color-mix(in srgb, var(--dsw-alias-label-tertiary) 48%, transparent) !important;}
.ofm_root ::selection{background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 20%, transparent) !important;}
.ofm_root input,.ofm_root textarea{caret-color: var(--dsw-alias-state-business-primary) !important;}
.ofm_root :focus-visible{outline: 2px solid color-mix(in srgb, var(--dsw-alias-state-business-primary) 72%, transparent) !important;
  outline-offset: 2px !important;
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--dsw-alias-state-business-primary) 10%, transparent) !important;
  transition: box-shadow .18s var(--ease-instrument), outline-color .18s var(--ease-instrument) !important;}
@media not (prefers-color-scheme: dark){
.ofm_root .ofm_btn{box-shadow: inset 0 1px 0 rgb(255 255 255 / 36%) !important;}
.ofm_root .ofm_btn:hover:not(:disabled){box-shadow: inset 0 1px 0 rgb(255 255 255 / 44%) !important;}
.ofm_root .ofm_pill,.ofm_root .ofm_badge{box-shadow: inset 0 1px 0 rgb(255 255 255 / 30%) !important;}
.ofm_root .ofm_input{box-shadow: inset 0 1px 0 rgb(255 255 255 / 34%), inset 0 2px 6px -2px rgb(0 0 0 / 6%) !important;}
}
.ofm_root .ofm_chan::before{height: 2px !important;
  box-shadow: 0 1px 0 rgb(255 255 255 / 6%) !important;}
.ofm_root .ofm_chan[data-state="on"]{border-color: color-mix(in srgb, var(--chan-accent, var(--dsw-alias-state-business-primary)) 30%, var(--dsw-alias-border-l2)) !important;
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 7%) !important;}
@media (prefers-reduced-motion:reduce){
.ofm_page{animation:none}
.ofm_chan{transition:none}
}
.ofm_root{font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Helvetica Neue",
    Arial, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif !important;
  font-size: 12.5px !important;
  line-height: 1.55 !important;
  letter-spacing: 0 !important;
  -webkit-font-smoothing: antialiased;}
.ofm_root .ofm_mono,.ofm_root .ofm_id{font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace !important;
  font-variant-numeric: tabular-nums !important;}
.ofm_root::before{display:none !important}
.ofm_root .ofm_aurora{display:none !important}
.ofm_root *,.ofm_root *::before,.ofm_root *::after{animation: none !important;
  transition: none !important;
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
  text-shadow: none !important;}
.ofm_root .ofm_btn::after{display:none !important}
.ofm_root .ofm_hero,.ofm_root .ofm_modal,.ofm_root .ofm_glass,.ofm_root .ofm_callout{background: var(--dsw-alias-bg-layer-2, transparent) !important;
  border: 1px solid var(--dsw-alias-border-l1, currentColor) !important;
  border-radius: 6px !important;
  box-shadow: none !important;}
.ofm_root .ofm_hero{background: var(--dsw-alias-bg-layer-1, transparent) !important}
.ofm_root .ofm_btn,.ofm_root .ofm_minibtn,.ofm_root .ofm_foldtoggle{background: transparent !important;
  border: 1px solid var(--dsw-alias-border-l1, currentColor) !important;
  border-radius: 4px !important;
  box-shadow: none !important;
  color: var(--dsw-alias-label-primary) !important;
  transform: none !important;}
.ofm_root .ofm_minibtn,.ofm_root .ofm_foldtoggle{border: 0 !important; padding-left: 0 !important; padding-right: 0 !important}
.ofm_root .ofm_btn:hover:not(:disabled),.ofm_root .ofm_minibtn:hover:not(:disabled){background: var(--dsw-alias-bg-layer-1, transparent) !important;
  border-color: var(--dsw-alias-label-tertiary, currentColor) !important;
  box-shadow: none !important;
  transform: none !important;}
.ofm_root .ofm_btn:disabled{opacity: .45 !important}
.ofm_root .ofm_input,.ofm_root .ofm_input:focus{background: var(--dsw-alias-bg-layer-1, transparent) !important;
  border: 1px solid var(--dsw-alias-border-l1, currentColor) !important;
  border-radius: 4px !important;
  box-shadow: none !important;
  outline: none !important;}
.ofm_root .ofm_input:focus{border-color: var(--dsw-alias-label-secondary, currentColor) !important}
.ofm_root .ofm_pill,.ofm_root .ofm_tagpill,.ofm_root .ofm_badge{border-radius: 4px !important;
  box-shadow: none !important;
  background: transparent !important;
  border: 1px solid var(--dsw-alias-border-l1, currentColor) !important;
  font-size: 11px !important;
  letter-spacing: 0 !important;}
.ofm_root .ofm_skel{border-radius: 3px !important; box-shadow: none !important}
.ofm_root ::-webkit-scrollbar{width: 8px !important; height: 8px !important}
.ofm_root ::-webkit-scrollbar-thumb{background: var(--dsw-alias-border-l2, currentColor) !important;
  border: 0 !important;
  border-radius: 2px !important;}
.ofm_root .ofm_pagetitle{font-size: 15px !important; font-weight: 600 !important; letter-spacing: 0 !important}
.ofm_root h1,.ofm_root h2,.ofm_root h3,.ofm_root h4{letter-spacing: 0 !important; text-transform: none !important}
.ofm_root,.ofm_root *{animation:none!important;transition:none!important;transform:none!important;box-shadow:none!important;text-shadow:none!important;backdrop-filter:none!important;filter:none!important;background-image:none!important}
.ofm_root{gap:10px!important;font-size:12.5px!important;max-width:960px!important}
.ofm_root::before,.ofm_aurora{display:none!important}
.ofm_hero,.ofm_chan,.ofm_modal,.ofm_callout,.ofm_glass{border-radius:4px!important;border:1px solid var(--dsw-alias-border-l1)!important;background:var(--dsw-alias-bg-layer-1)!important}
.ofm_chan{border-color:var(--dsw-alias-border-l1)!important}
.ofm_chan[data-state]{border-color:var(--dsw-alias-border-l1)!important;background:var(--dsw-alias-bg-layer-1)!important}
.ofm_chan[data-state]::before,.ofm_chan::before{display:none!important;background:none!important}
.ofm_chan[data-state]:hover{border-color:var(--dsw-alias-border-l2)!important}
.ofm_chan .ofm_chanmeta,.ofm_chan .ofm_note{color:var(--dsw-alias-label-tertiary)!important}
.ofm_chan .ofm_chanstate{color:var(--dsw-alias-label-secondary)!important;font-size:11.5px!important;font-weight:600!important}
.ofm_chan:hover{border-color:var(--dsw-alias-border-l2)!important}
.ofm_pill,.ofm_badge{border-radius:3px!important;border:1px solid var(--dsw-alias-border-l1)!important;background:transparent!important;color:var(--dsw-alias-label-secondary)!important;box-shadow:none!important;font-weight:500!important;letter-spacing:0!important;text-transform:none!important}
.ofm_dot{box-shadow:none!important}
.ofm_root button{border-radius:3px!important;border:1px solid var(--dsw-alias-border-l1)!important;background:transparent!important;box-shadow:none!important;font-weight:500!important;color:var(--dsw-alias-label-secondary)!important}
.ofm_root button:hover{background:var(--dsw-alias-bg-layer-2)!important;color:var(--dsw-alias-label-primary)!important}
.ofm_pagetitle h2{background:none!important;-webkit-text-fill-color:currentColor!important;color:var(--dsw-alias-label-primary)!important;font-size:15px!important;font-weight:600!important;letter-spacing:0!important}
.ofm_pagetitle p,.ofm_note{color:var(--dsw-alias-label-tertiary)!important;font-size:12px!important}
.ofm_root h3{font-size:12.5px!important;font-weight:600!important;letter-spacing:0!important;color:var(--dsw-alias-label-primary)!important}
.ofm_root .ofm_chan[data-state],.ofm_root .ofm_chan[data-state="on"],.ofm_root .ofm_chan[data-state="idle"],.ofm_root .ofm_chan[data-state="off"]{border-color:var(--dsw-alias-border-l1)!important;box-shadow:none!important;background:var(--dsw-alias-bg-layer-1)!important}
.ofm_root .ofm_chan[data-state]:hover{border-color:var(--dsw-alias-border-l2)!important;box-shadow:none!important}
.ofm_root .ofm_chan[data-state]::before,.ofm_root .ofm_chan[data-state]::after{display:none!important;background:none!important}
.ofm_root .ofm_btn.primary,.ofm_root button.primary{background:transparent!important;background-image:none!important;border:1px solid var(--dsw-alias-border-l1)!important;color:var(--dsw-alias-label-primary)!important;box-shadow:none!important}
.ofm_root .ofm_btn.primary:hover,.ofm_root button.primary:hover{background:var(--dsw-alias-bg-layer-2)!important;color:var(--dsw-alias-label-primary)!important}
.ofm_root .ofm_dot.ok,.ofm_root .ofm_dot.warn,.ofm_root .ofm_dot.err{background:var(--dsw-alias-label-tertiary)!important;box-shadow:none!important}
.ofm_root .ofm_dot.ok{background:#2ea043!important;box-shadow:0 0 0 3px rgb(46 160 67 / 18%)!important;opacity:1!important}
.ofm_root .ofm_pill .ofm_dot.ok{background:#2ea043!important}
.ofm_root .ofm_pill.ok{border-color:rgb(46 160 67 / 45%)!important;color:#2ea043!important}
.ofm_root{--gap:7px;gap:10px;line-height:1.45}
.ofm_root .ofm_hero{padding:14px 16px;gap:8px;border-radius:12px;background:var(--dsw-alias-bg-layer-2)}
.ofm_root .ofm_pagetitle h2{font-size:19px;letter-spacing:-.3px;background:none;-webkit-text-fill-color:currentColor;color:var(--dsw-alias-label-primary)}
.ofm_root .ofm_chanwrap{gap:10px;grid-template-columns:repeat(auto-fill,minmax(300px,1fr))}
.ofm_root .ofm_chan{padding:12px 13px;gap:8px;border-radius:12px;box-shadow:none;background:var(--dsw-alias-bg-layer-2)}
.ofm_root .ofm_chan:hover{transform:none;box-shadow:none}
.ofm_root .ofm_pill{padding:2px 8px;font-size:11px;box-shadow:none}
.ofm_root .ofm_dot.ok{box-shadow:none}
.ofm_root .ofm_btn{padding:5px 11px;font-size:11.5px;box-shadow:none;background:var(--dsw-alias-bg-layer-3)}
.ofm_root .ofm_btn:hover:not(:disabled){transform:none;box-shadow:none}
.ofm_root .ofm_row{gap:6px}
.ofm_risk{width:min(560px,94vw);max-height:88vh;border-radius:16px;border:1px solid #8a2020;background:#12100f;color:#e8e2dc;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 30px 90px rgb(0 0 0 / 62%)}
.ofm_risk_title{margin:0 0 4px;font-size:clamp(26px,4.2vw,40px);font-weight:900;letter-spacing:.16em;line-height:1.2;text-align:center;color:#f5f5f5;white-space:nowrap}
.ofm_risk_body{padding:16px 24px;overflow:auto;font-size:12.5px;line-height:1.85;color:#cfc4bc}
.ofm_risk_body p{margin:0 0 9px}
.ofm_risk_body b{color:#ff6b5e}
.ofm_risk_body ol{margin:0 0 10px;padding-left:18px}
.ofm_risk_body li{margin-bottom:6px}
.ofm_risk_foot{position:relative;padding:20px 24px 30px;display:flex;flex-direction:column;align-items:center;gap:22px;border-top:1px solid #3a1c1c}
.ofm_risk_delete{display:block;width:min(420px,100%);margin:0 auto;padding:20px 24px;border-radius:6px;border:2px solid #ff1f1f;background:#8b0000;color:#fff;font-size:19px;font-weight:900;line-height:1.35;letter-spacing:.12em;text-align:center;cursor:pointer;white-space:nowrap;text-shadow:0 1px 2px rgb(0 0 0 / 55%);box-shadow:0 0 0 1px rgb(255 31 31 / 45%),0 0 30px rgb(160 0 0 / 60%),0 12px 34px rgb(0 0 0 / 45%);animation:ofm-risk-pulse 1.8s ease-in-out infinite}
.ofm_risk_delete:hover{background:#a30000;border-color:#ff4d4d}
.ofm_risk_delete[disabled]{cursor:progress;opacity:.75;animation:none}
@keyframes ofm-risk-pulse{0%,100%{box-shadow:0 0 0 1px rgb(255 31 31 / 40%),0 0 22px rgb(160 0 0 / 45%),0 10px 28px rgb(0 0 0 / 40%)}50%{box-shadow:0 0 0 2px rgb(255 31 31 / 62%),0 0 42px rgb(160 0 0 / 72%),0 14px 38px rgb(0 0 0 / 50%)}}
.ofm_risk_ignore{align-self:flex-end;margin-top:-8px;padding:3px 6px;border:0;background:transparent;color:#3a3230;font-size:10.5px;line-height:1.4;cursor:pointer;opacity:.5;transition:opacity .2s ease,color .2s ease}
.ofm_risk_ignore:hover{opacity:.85;color:#6b5a55}
.ofm_root .ofm_chan.off{opacity:1!important;border-style:dashed!important;border-color:color-mix(in srgb,var(--dsw-alias-label-tertiary) 52%,transparent)!important}
.ofm_root .ofm_chan[data-state="off"] .ofm_chanstate{color:var(--dsw-alias-label-primary)!important;
  background:color-mix(in srgb,var(--dsw-alias-label-tertiary) 20%,transparent)!important;
  border-color:transparent!important;
  font-weight:700!important;
  font-size:11.5px!important;}
.ofm_root .ofm_chan[data-state="off"] .ofm_chanstate .ofm_dot{background:var(--dsw-alias-label-secondary)!important;box-shadow:none!important}
`

export function injectStyles() {
  const style = document.createElement('style')
  style.setAttribute('data-plugin', 'dsh-get-it-for-free')
  style.textContent = CSS
  document.head.appendChild(style)
  return () => style.remove()
}
