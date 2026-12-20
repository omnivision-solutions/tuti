import { Text } from "@react-email/components";
import { creditFeatures } from "@tuti/shared";

import { Buttons, Layout, textStyle } from "./layout";
import { Eyebrow, Title } from "./tuti";

type CreditsProps = {
  projectName: string;
  /** Out of credits (AI paused), rather than running low. */
  out: boolean;
  /** Credits left, as the app shows them (running low only). */
  left: string;
  /** The project's Settings → Billing. */
  url: string;
  /** Its emails past its plan's allowance spend credits too (emailsSpendCredits), so they wait as well. */
  emails?: boolean;
};

/** "120 credits left", "1 credit left" (`left` as the app shows it: "0.5" stays plural). */
const creditsLeft = (left: string) => `${left} ${left === "1" ? "credit" : "credits"} left`;

/** To a project's owners and admins: its credits are running low, or out (docs/plan.md, AI usage per project). */
export function CreditsEmail({ projectName, out, left, url, emails = false }: CreditsProps) {
  return (
    <Layout
      label="Billing"
      preview={out ? `Tuti AI is paused until ${projectName} has more credits.` : `${projectName} has ${creditsLeft(left)}.`}
      footer={
        <>
          You get this as an owner or admin of {projectName}, once until the project gets more credits.
        </>
      }
    >
      <Eyebrow>{projectName} · Billing</Eyebrow>
      <Title>{out ? "Out of credits" : creditsLeft(left)}</Title>
      <Text style={textStyle}>
        {out ? (
          <>
            <strong>{projectName}</strong> is out of credits, so {creditFeatures(emails)} are paused until it has
            more. Nothing is lost: merged pull requests wait as Paused for you to resume them.
          </>
        ) : (
          <>
            <strong>{projectName}</strong> has {creditsLeft(left)}. When they run out, {creditFeatures(emails)} pause until it
            has more.
          </>
        )}
      </Text>
      <Buttons href={url} label="See Billing" />
    </Layout>
  );
}

export const creditsEmail = (props: CreditsProps) => ({
  subject: props.out ? `${props.projectName} is out of credits` : `${props.projectName} is running low on credits`,
  body: <CreditsEmail {...props} />,
});
