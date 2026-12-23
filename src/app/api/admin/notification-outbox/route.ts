import { NextRequest, NextResponse } from "next/server";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { requireAdmin } from "@/lib/admin-auth";
import { logSafeServerError } from "@/lib/safe-server-log";
export const dynamic = "force-dynamic";
const supabase = createLazySupabaseClient(undefined) as any;
const privateJson = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } });
export async function GET(request: NextRequest) {
  try {
    const auth = await requireAdmin(request);
    if (!auth.authorized) return auth.response;
    const { data: rows, error } = await supabase.from("line_notification_outbox").select("id,event_key,status,attempt_count,last_error,created_at,failed_at,recipient_user_id").eq("status","failed").order("failed_at",{ascending:false}).limit(100);
    if (error) throw error;
    const userIds=[...new Set((rows??[]).map((r:any)=>r.recipient_user_id).filter(Boolean))];
    const {data:users,error:ue}=userIds.length?await supabase.from("users").select("id,display_name").in("id",userIds):{data:[],error:null};
    if(ue) throw ue;
    const userMap=new Map((users??[]).map((u:any)=>[u.id,u.display_name]));
    const outboxIds=(rows??[]).map((r:any)=>r.id);
    const {data:actions,error:ae}=outboxIds.length?await supabase.from("line_notification_outbox_admin_actions").select("id,outbox_id,admin_line_user_id,action_type,previous_attempt_count,note,created_at").in("outbox_id",outboxIds).order("created_at",{ascending:false}):{data:[],error:null};
    if(ae) throw ae;
    const byId=new Map<string,any[]>();
    for(const a of actions??[]){const list=byId.get(a.outbox_id)??[];list.push(a);byId.set(a.outbox_id,list);}
    return privateJson({notifications:(rows??[]).map((r:any)=>({...r,recipient_name:userMap.get(r.recipient_user_id)??null,admin_actions:byId.get(r.id)??[]}))});
  } catch(error){logSafeServerError("通知Outbox管理一覧APIエラー:",error);return privateJson({error:"失敗した通知を取得できませんでした。"},500);}
}