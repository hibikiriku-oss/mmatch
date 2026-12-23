"use client";

import { useParams } from "next/navigation";
import GroupChat from "@/components/GroupChat";

export default function LiveEventGroupChatPage() {
  const params = useParams<{ id: string }>();
  return (
    <GroupChat
      scopeType="live_event"
      scopeId={params.id}
      title="ライブイベントのグループチャット"
      backPath={`/performer/live-events/${params.id}`}
    />
  );
}
