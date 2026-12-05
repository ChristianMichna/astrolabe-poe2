import { AppShell } from "./shell/AppShell";
import { useRoute } from "./shell/route";
import { ComparePage } from "./views/ComparePage";
import { AlternativesPage } from "./views/AlternativesPage";
import { CatalogPage } from "./views/CatalogPage";
import { About } from "./views/About";
import { DesignSystem } from "./views/DesignSystem";
import { GuidePage } from "./views/GuidePage";
import { ImportPage } from "./views/ImportPage";
import { PassiveTreePage } from "./views/PassiveTreePage";
import { TreeEditorPage } from "./views/TreeEditorPage";
import { PlanWithClaude } from "./views/PlanWithClaude";
import { SetupPage } from "./views/SetupPage";
import { TourProvider } from "./tour/TourProvider";

export function App() {
  const route = useRoute();
  return (
    <TourProvider>
      <AppShell route={route}>
        {route === "about" ? (
          <About />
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
    </TourProvider>
  );
}
