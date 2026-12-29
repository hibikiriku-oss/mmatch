"use client";
import {useCallback,useEffect,useState} from "react";
import {getAdminAuthorizationHeaders,recoverAdminLiffAfterUnauthorized,clearAdminLiffUnauthorizedRecovery} from "@/lib/admin-liff-auth";
import OperationResultModal from "@/components/OperationResultModal";
type Action={id:string;admin_line_user_id:string;note:string;created_at:string;previous_attempt_count:number};
type FailedNotification={id:string;event_key:string;attempt_count:number;last_error:string|null;created_at:string;failed_at:string|null;recipient_name:string|null;admin_actions:Action[]};
type Props={token:string};
async function adminFetch(url:string,init:RequestInit={}){
 const auth=await getAdminAuthorizationHeaders();const headers=new Headers(init.headers);
 for(const [k,v] of Object.entries(auth))headers.set(k,v);
 const response=await fetch(url,{...init,headers,cache:"no-store"});
 if(response.status===401)recoverAdminLiffAfterUnauthorized();else if(response.ok)clearAdminLiffUnauthorizedRecovery();
 return response;
}
export default function AdminNotificationOutboxPanel({token:_token}:Props){
 const [items,setItems]=useState<FailedNotification[]>([]);const [notes,setNotes]=useState<Record<string,string>>({});
 const [loading,setLoading]=useState(false);const [saving,setSaving]=useState("");const [error,setError]=useState("");const [notice,setNotice]=useState("");const [operationResult,setOperationResult]=useState<{kind:"success"|"error";title:string;message:string}|null>(null);
 const load=useCallback(async()=>{setLoading(true);setError("");try{const r=await adminFetch("/api/admin/notification-outbox");const d=await r.json().catch(()=>({}));if(!r.ok)throw new Error(d.error||"失敗した通知を取得できませんでした。");setItems(d.notifications??[]);}catch(e){setError(e instanceof Error?e.message:"取得に失敗しました。");setItems([]);}finally{setLoading(false);}},[]);
 useEffect(()=>{void load();},[load]);
 const date=(v:string|null)=>v?new Date(v).toLocaleString("ja-JP"):"—";
 const retry=async(item:FailedNotification)=>{const note=(notes[item.id]??"").trim();if(!note){setError("再送理由を入力してください。");return;}if(!window.confirm("この失敗通知を再送待ちにし、LINEへの送信を試みますか？"))return;setSaving(item.id);setError("");setNotice("");try{const r=await adminFetch(`/api/admin/notification-outbox/${item.id}`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({note})});const d=await r.json().catch(()=>({}));if(!r.ok)throw new Error(d.error||"通知を再送できませんでした。");setNotice("");setOperationResult({kind:"success",title:"通知の再送処理を開始しました",message:"通知を再送待ちにし、送信処理を実行しました。送信結果は一覧を更新して確認してください。"});setNotes(p=>({...p,[item.id]:""}));await load();}catch(e){const message=e instanceof Error?e.message:"再送に失敗しました。";setError(message);setOperationResult({kind:"error",title:"通知を再送できませんでした",message});}finally{setSaving("");}};
 return <div className="space-y-4">
  <OperationResultModal open={operationResult!==null} kind={operationResult?.kind??"success"} title={operationResult?.title??""} message={operationResult?.message??""} onClose={()=>setOperationResult(null)} />
  <section className="rounded-2xl bg-white p-4 shadow-sm"><h2 className="mb-2 text-lg font-bold">LINE通知エラー管理</h2><p className="text-sm text-gray-600">失敗状態の通知のみ表示します。再送理由と操作履歴を保存します。</p><p className="mt-2 text-sm text-gray-500">表示件数：{items.length}件（最大100件）</p><button type="button" onClick={()=>void load()} disabled={loading} className="mt-3 rounded-lg border px-3 py-2 text-sm font-semibold disabled:opacity-50">{loading?"更新中…":"一覧を更新"}</button></section>
  {error&&<div role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</div>}{notice&&<div role="status" className="rounded-xl bg-green-50 p-3 text-sm text-green-800">{notice}</div>}
  {loading?<p className="py-8 text-center text-sm text-gray-500">読み込み中…</p>:items.length===0?<p className="rounded-xl bg-white p-6 text-center text-sm text-gray-500">失敗中の通知はありません。</p>:items.map(item=><article key={item.id} className="space-y-3 rounded-2xl bg-white p-4 shadow-sm">
   <div><h3 className="break-all text-sm font-bold">{item.event_key}</h3><p className="mt-1 text-xs text-gray-500">宛先：{item.recipient_name??"ユーザー情報なし"} / 試行回数：{item.attempt_count}</p><p className="text-xs text-gray-500">失敗日時：{date(item.failed_at)} / 登録日時：{date(item.created_at)}</p></div>
   <div className="rounded-lg bg-red-50 p-3 text-xs text-red-800"><p className="font-bold">直近のエラー</p><p className="mt-1 whitespace-pre-wrap break-words">{item.last_error??"詳細なし"}</p></div>
   {item.admin_actions?.length>0&&<div className="space-y-1 text-xs text-gray-500"><p className="font-bold">再送履歴</p>{item.admin_actions.map(a=><p key={a.id}>{date(a.created_at)}・{a.admin_line_user_id==="system"?"システム":"管理者"}（前回試行{a.previous_attempt_count}回）：{a.note}</p>)}</div>}
   <textarea rows={2} maxLength={1000} value={notes[item.id]??""} onChange={e=>setNotes(p=>({...p,[item.id]:e.target.value}))} placeholder="手動再送の理由" className="w-full rounded-xl border p-3 text-sm"/>
   <button type="button" disabled={saving===item.id} onClick={()=>void retry(item)} className="w-full rounded-xl bg-black px-4 py-3 text-sm font-bold text-white disabled:opacity-50">{saving===item.id?"再送処理中…":"手動で再送する"}</button>
  </article>)}
 </div>;
}