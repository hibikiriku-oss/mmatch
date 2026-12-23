import { NextRequest, NextResponse } from "next/server";
import { createLazySupabaseClient } from "@/lib/supabase-server";
import { requireAdmin } from "@/lib/admin-auth";
import { drainLineNotificationOutbox } from "@/lib/line-notification-outbox";
export const dynamic = "force-dynamic";
const supabase = createLazySupabaseClient(undefined) as any;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export async function POST(request:NextRequest,context:{params:Promise<{id:string}>}){
  try{
    const auth=await requireAdmin(request);if(!auth.authorized)return auth.response;
    const {id}=await context.params;if(!UUID.test(id))return NextResponse.json({error:"通知IDが不正です。 "},{status:400});
    const body=await request.json().catch(()=>null);
    const note=body&&typeof body==="object"&&!Array.isArray(body)&&typeof body.note==="string"?body.note.trim():"";
    if(!note||note.length>1000)return NextResponse.json({error:"再送理由は1〜1000文字で入力してください。"},{status:400});
    const {data,error}=await supabase.rpc("admin_retry_line_notification_outbox",{p_id:id,p_admin_line_user_id:auth.userId,p_note:note});
    if(error){console.error("通知Outbox手動再送RPCエラー:",error.code??error.name);return NextResponse.json({error:"通知を再送待ちにできませんでした。"},{status:500});}
    if(!data?.success)return NextResponse.json({error:data?.errorMessage??"通知を再送できませんでした。"},{status:409});
    let delivery=null;try{delivery=await drainLineNotificationOutbox(supabase,5);}catch(e){console.error("通知Outbox手動再送処理エラー:",e instanceof Error?e.name:"UNKNOWN");}
    return NextResponse.json({success:true,result:data,delivery},{headers:{"Cache-Control":"no-store, no-cache, must-revalidate"}});
  }catch(e){console.error("通知Outbox手動再送APIエラー:",e instanceof Error?e.name:"UNKNOWN");return NextResponse.json({error:"通知を再送できませんでした。"},{status:500});}
}