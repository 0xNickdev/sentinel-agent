import { OutcomeAgentView } from "@/components/OutcomesView";

export const metadata = { title: "Sentinel · Agent record" };
export default async function OutcomeAgentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <OutcomeAgentView id={id} />;
}
