// ACB foundation: a part not needed at start, loaded the first time it is drawn, so that the renderer's start-up JavaScript
// stays within its budget (scripts/check-bundle-size.mjs). Everything a press rests on belongs in one part with its button:
// until the part is there nothing of it is drawn, and there is nothing to press.
import { lazy, Suspense, type ComponentType } from 'react'

export function lazyPart<Props extends object>(load: () => Promise<ComponentType<Props>>): ComponentType<Props> {
  const Loaded = lazy<ComponentType<Props>>(() => load()
    // Asked for once an app run: a part that did not come stays away until the app is opened again, and the screen around it stands.
    .catch(() => function NotLoaded() { return <p role="alert" className="text-small text-text-muted">表示できませんでした。ACB を開き直してください。</p> })
    .then(part => ({ default: part })))
  return function LazyPart(props: Props) {
    return <Suspense fallback={null}><Loaded {...props} /></Suspense>
  }
}
