
create table if not exists public.lesson_withdrawal_requests (
  id uuid primary key default gen_random_uuid(),
  lesson_application_id uuid not null references public.lesson_applications(id) on delete cascade,
  requested_by_performer_id uuid not null references public.performers(id),
  reason text not null check (char_length(btrim(reason)) between 1 and 2000),
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  requested_at timestamptz not null default now(),
  responded_at timestamptz,
  responded_by_performer_id uuid references public.performers(id),
  response_note text check (response_note is null or char_length(response_note) <= 1000)
);

create index if not exists lesson_withdrawal_requests_application_created_idx
  on public.lesson_withdrawal_requests(lesson_application_id, requested_at desc);
create unique index if not exists lesson_withdrawal_requests_one_pending_idx
  on public.lesson_withdrawal_requests(lesson_application_id)
  where status = 'pending';

alter table public.lesson_withdrawal_requests enable row level security;
revoke all on public.lesson_withdrawal_requests from public, anon, authenticated;
grant all on public.lesson_withdrawal_requests to service_role;

create or replace function public.request_lesson_withdrawal(
  p_lesson_application_id uuid,
  p_actor_performer_id uuid,
  p_reason text
) returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog', 'public', 'pg_temp'
as $function$
declare
  v_app public.lesson_applications%rowtype;
  v_offer public.lesson_offers%rowtype;
  v_request_id uuid;
  v_teacher_line_user_id text;
begin
  perform pg_advisory_xact_lock(2147483000, 20261116);
  if p_lesson_application_id is null or p_actor_performer_id is null
     or p_reason is null or char_length(btrim(p_reason)) not between 1 and 2000 then
    return jsonb_build_object('success', false, 'errorMessage', '取り下げ理由を1〜2000文字で入力してください');
  end if;

  select * into v_app from public.lesson_applications
  where id = p_lesson_application_id for update;
  if not found then
    return jsonb_build_object('success', false, 'errorMessage', 'レッスン応募が見つかりません');
  end if;
  select * into v_offer from public.lesson_offers
  where id = v_app.lesson_offer_id for update;
  if not found then
    return jsonb_build_object('success', false, 'errorMessage', 'レッスン募集が見つかりません');
  end if;
  if p_actor_performer_id <> v_app.applicant_performer_id then
    return jsonb_build_object('success', false, 'errorMessage', '応募者本人のみ取り下げ申請できます');
  end if;
  if v_app.status <> 'matched' then
    return jsonb_build_object('success', false, 'errorMessage', '成立済みのレッスンのみ申請できます');
  end if;
  if v_app.completed_at is not null or v_app.completion_disputed_at is not null then
    return jsonb_build_object('success', false, 'errorMessage', '完了済み、または異議申し立て中のレッスンは申請できません');
  end if;
  if exists (
    select 1 from public.lesson_withdrawal_requests
    where lesson_application_id = v_app.id and status = 'pending'
  ) then
    return jsonb_build_object('success', false, 'errorMessage', '先生の確認待ちの取り下げ申請があります');
  end if;

  insert into public.lesson_withdrawal_requests (
    lesson_application_id, requested_by_performer_id, reason
  ) values (
    v_app.id, p_actor_performer_id, btrim(p_reason)
  ) returning id into v_request_id;

  select u.line_user_id into v_teacher_line_user_id
  from public.performers p
  join public.users u on u.id = p.user_id
  where p.id = v_offer.performer_id
    and u.account_status = 'active'
    and nullif(u.line_user_id, '') is not null
    and u.line_user_id not like 'withdrawn:%';

  if v_teacher_line_user_id is not null then
    insert into public.line_notification_outbox(event_key, recipient_line_user_id, messages)
    values (
      'lesson_withdrawal_requested:' || v_request_id::text,
      v_teacher_line_user_id,
      jsonb_build_array(jsonb_build_object(
        'type', 'text',
        'text', '生徒からレッスンの取り下げ申請が届きました。理由を確認して、レッスン詳細画面から承認または却下してください。募集：' || coalesce(v_offer.title, 'レッスン')
      ))
    ) on conflict (event_key) do nothing;
  end if;

  return jsonb_build_object('success', true, 'requestId', v_request_id);
end;
$function$;

create or replace function public.respond_to_lesson_withdrawal(
  p_request_id uuid,
  p_actor_performer_id uuid,
  p_approve boolean,
  p_response_note text default null
) returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog', 'public', 'pg_temp'
as $function$
declare
  v_request public.lesson_withdrawal_requests%rowtype;
  v_app public.lesson_applications%rowtype;
  v_offer public.lesson_offers%rowtype;
  v_cancel_result jsonb;
  v_student_line_user_id text;
begin
  perform pg_advisory_xact_lock(2147483000, 20261116);
  if p_request_id is null or p_actor_performer_id is null then
    return jsonb_build_object('success', false, 'errorMessage', '申請情報が正しくありません');
  end if;
  if p_response_note is not null and char_length(p_response_note) > 1000 then
    return jsonb_build_object('success', false, 'errorMessage', '回答は1000文字以内で入力してください');
  end if;

  select * into v_request from public.lesson_withdrawal_requests
  where id = p_request_id for update;
  if not found then
    return jsonb_build_object('success', false, 'errorMessage', '取り下げ申請が見つかりません');
  end if;
  select * into v_app from public.lesson_applications
  where id = v_request.lesson_application_id for update;
  if not found then
    return jsonb_build_object('success', false, 'errorMessage', 'レッスン応募が見つかりません');
  end if;
  select * into v_offer from public.lesson_offers
  where id = v_app.lesson_offer_id for update;
  if not found or p_actor_performer_id <> v_offer.performer_id then
    return jsonb_build_object('success', false, 'errorMessage', '募集者本人のみ回答できます');
  end if;
  if v_request.status <> 'pending' then
    return jsonb_build_object('success', false, 'errorMessage', 'この申請は既に回答済みです');
  end if;

  if p_approve then
    v_cancel_result := public.cancel_lesson_application_with_refund(v_app.id, p_actor_performer_id);
    if coalesce((v_cancel_result->>'success')::boolean, false) is not true then
      return jsonb_build_object('success', false, 'errorMessage', coalesce(v_cancel_result->>'errorMessage', 'レッスンのキャンセルに失敗しました'));
    end if;
    update public.lesson_withdrawal_requests
      set status = 'approved', responded_at = now(),
          responded_by_performer_id = p_actor_performer_id,
          response_note = nullif(btrim(coalesce(p_response_note, '')), '')
    where id = v_request.id;
    return jsonb_build_object(
      'success', true, 'status', 'approved',
      'refundAmount', coalesce((v_cancel_result->>'refundAmount')::integer, 0),
      'refundPendingAmount', coalesce((v_cancel_result->>'refundPendingAmount')::integer, 0)
    );
  end if;

  update public.lesson_withdrawal_requests
    set status = 'rejected', responded_at = now(),
        responded_by_performer_id = p_actor_performer_id,
        response_note = nullif(btrim(coalesce(p_response_note, '')), '')
  where id = v_request.id;

  select u.line_user_id into v_student_line_user_id
  from public.performers p
  join public.users u on u.id = p.user_id
  where p.id = v_app.applicant_performer_id
    and u.account_status = 'active'
    and nullif(u.line_user_id, '') is not null
    and u.line_user_id not like 'withdrawn:%';

  if v_student_line_user_id is not null then
    insert into public.line_notification_outbox(event_key, recipient_line_user_id, messages)
    values (
      'lesson_withdrawal_rejected:' || v_request.id::text,
      v_student_line_user_id,
      jsonb_build_array(jsonb_build_object(
        'type', 'text',
        'text', 'レッスンの取り下げ申請は先生により承認されませんでした。' ||
          case when nullif(btrim(coalesce(p_response_note, '')), '') is not null
            then ' 先生からの回答：' || btrim(p_response_note) else '' end ||
          ' 募集：' || coalesce(v_offer.title, 'レッスン')
      ))
    ) on conflict (event_key) do nothing;
  end if;

  return jsonb_build_object('success', true, 'status', 'rejected');
end;
$function$;

alter function public.request_lesson_withdrawal(uuid, uuid, text) owner to postgres;
alter function public.respond_to_lesson_withdrawal(uuid, uuid, boolean, text) owner to postgres;
revoke all on function public.request_lesson_withdrawal(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.respond_to_lesson_withdrawal(uuid, uuid, boolean, text) from public, anon, authenticated;
grant execute on function public.request_lesson_withdrawal(uuid, uuid, text) to service_role;
grant execute on function public.respond_to_lesson_withdrawal(uuid, uuid, boolean, text) to service_role;
