/**
 * The capture and edit forms in sheets, each loaded the first time it opens (so pages that offer them never carry
 * the forms, the drill compiler or the AI tasks in their own chunk).
 */
import { lazy, Suspense, type ComponentProps } from "react";
import { Sheet } from "../Sheet";

const GrammarForm = lazy(() => import("./GrammarForm").then((m) => ({ default: m.GrammarForm })));
const ExprForm = lazy(() => import("./ExprForm").then((m) => ({ default: m.ExprForm })));
const StudyCaptureSheet = lazy(() => import("./StudyCaptureSheet").then((m) => ({ default: m.StudyCaptureSheet })));
const OverlayItemEditor = lazy(() => import("./OverlayItemEditor").then((m) => ({ default: m.OverlayItemEditor })));

const Loading = () => (
  <div className="learn-loading">
    <span className="spinner" />
  </div>
);

type GrammarFormProps = ComponentProps<typeof GrammarForm>;
type ExprFormProps = ComponentProps<typeof ExprForm>;
type CaptureProps = ComponentProps<typeof StudyCaptureSheet>;

export function GrammarFormSheet({ open, title, onClose, form }: { open: boolean; title: string; onClose: () => void; form: GrammarFormProps | null }) {
  return (
    <Sheet open={open} onClose={onClose} label={title} wide>
      <h2 className="sheet-title">{title}</h2>
      {open && form && (
        <Suspense fallback={<Loading />}>
          <GrammarForm {...form} />
        </Suspense>
      )}
    </Sheet>
  );
}

export function ExprFormSheet({ open, title, onClose, form }: { open: boolean; title: string; onClose: () => void; form: ExprFormProps | null }) {
  return (
    <Sheet open={open} onClose={onClose} label={title}>
      <h2 className="sheet-title">{title}</h2>
      {open && form && (
        <Suspense fallback={<Loading />}>
          <ExprForm {...form} />
        </Suspense>
      )}
    </Sheet>
  );
}

export function StudyCaptureDialog({ open, title, onClose, capture }: { open: boolean; title: string; onClose: () => void; capture: CaptureProps }) {
  return (
    <Sheet open={open} onClose={onClose} label={title} wide>
      <h2 className="sheet-title">{title}</h2>
      {open && (
        <Suspense fallback={<Loading />}>
          <StudyCaptureSheet {...capture} />
        </Suspense>
      )}
    </Sheet>
  );
}

export function OverlayItemSheet({ open, onClose, editor }: { open: boolean; onClose: () => void; editor: ComponentProps<typeof OverlayItemEditor> | null }) {
  return (
    <Sheet open={open} onClose={onClose} label="编辑课堂补充">
      <h2 className="sheet-title">编辑课堂补充</h2>
      {open && editor && (
        <Suspense fallback={<Loading />}>
          <OverlayItemEditor {...editor} />
        </Suspense>
      )}
    </Sheet>
  );
}
