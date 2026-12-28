import { DioneBuddy } from "@/components/brand/DioneBuddy";
import { SkillPlayground } from "@/components/chat/SkillPlayground";

export default function SkillsPage() {
  return (
    <>
      <SkillPlayground />
      <DioneBuddy context={{ page: "skills", topic: "skills", facts: ["Viewing the Skills playground"] }} />
    </>
  );
}
