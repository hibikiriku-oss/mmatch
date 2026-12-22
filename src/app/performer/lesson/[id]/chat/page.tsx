"use client";

import { useParams } from "next/navigation";
import GroupChat from "@/components/GroupChat";

export default function LessonGroupChatPage() {
  const params = useParams<{ id: string }>();
  return (
    <GroupChat
      scopeType="lesson_offer"
      scopeId={params.id}
      title="レッスンのグループチャット"
      backPath={`/performer/lesson/${params.id}`}
    />
  );
}
