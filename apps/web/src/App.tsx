import { AppShell } from "./shell/AppShell";
import { useRoute } from "./shell/route";
import { Credits } from "./views/Credits";
import { DesignSystem } from "./views/DesignSystem";
import { GuidePage } from "./views/GuidePage";
import { PassiveTreePage } from "./views/PassiveTreePage";
import { PlanWithClaude } from "./views/PlanWithClaude";

export function App() {
  const route = useRoute();
  return (
    <AppShell route={route}>
      {route === "credits" ? (
        <Credits />
      ) : route === "design" ? (
        <DesignSystem />
      ) : route === "tree" ? (
        <PassiveTreePage />
      ) : route === "plan" ? (
        <PlanWithClaude />
      ) : (
        <GuidePage />
      )}
    </AppShell>
  );
}
