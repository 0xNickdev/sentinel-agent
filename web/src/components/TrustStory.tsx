import { PinnedScene } from "./story/PinnedScene";
import { AskPanel } from "./story/AskPanel";
import { Measured } from "./story/Measured";

/** Scroll-driven story: badge -> gap -> grade (pinned), an interactive should_i_pay panel, and the measured number. */
export function TrustStory() {
  return (
    <div>
      <PinnedScene />
      <AskPanel />
      <Measured />
    </div>
  );
}
