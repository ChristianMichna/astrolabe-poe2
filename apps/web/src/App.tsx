import { AppShell } from "./shell/AppShell";
import { useRoute } from "./shell/route";
import { ComparePage } from "./views/ComparePage";
import { AlternativesPage } from "./views/AlternativesPage";
import { CatalogPage } from "./views/CatalogPage";
import { Credits } from "./views/Credits";
import { DesignSystem } from "./views/DesignSystem";
import { GuidePage } from "./views/GuidePage";
import { ImportPage } from "./views/ImportPage";
import { PassiveTreePage } from "./views/PassiveTreePage";
import { TreeEditorPage } from "./views/TreeEditorPage";
import { PlanWithClaude } from "./views/PlanWithClaude";
import { SetupPage } from "./views/SetupPage";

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
      ) : route === "editor" ? (
        <TreeEditorPage />
      ) : route === "compare" ? (
        <ComparePage />
      ) : route === "import" ? (
        <ImportPage />
      ) : route === "catalog" ? (
        <CatalogPage />
      ) : route === "alternatives" ? (
        <AlternativesPage />
      ) : route === "setup" ? (
        <SetupPage />
      ) : route === "plan" ? (
        <PlanWithClaude />
      ) : (
        <GuidePage />
      )}
    </AppShell>
  );
}
