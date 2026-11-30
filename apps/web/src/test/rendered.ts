import { isValidElement, type ReactElement, type ReactNode } from "react";

/** A server component's output with the server components in it rendered too; a client component stays as its name and props. */
export async function rendered(node: ReactNode): Promise<unknown> {
  if (Array.isArray(node)) {
    return Promise.all(node.map((child: ReactNode) => rendered(child)));
  }
  if (!isValidElement(node)) {
    return node;
  }
  const { type, props } = node as ReactElement<Record<string, unknown>>;
  if (typeof type === "function") {
    // Only the component's own call is tried: a client component (hooks outside React) throws there and stays as its
    // props. What it renders is rendered outside the try, so a server component's error further down fails the test.
    let output: ReactNode;
    let called = false;
    try {
      output = await (type as (props: object) => ReactNode | Promise<ReactNode>)(props);
      called = true;
    } catch {
      // A client component: its props.
    }
    if (called) return rendered(output);
  }
  return { component: typeof type === "function" ? type.name : type, props: { ...props, children: await rendered(props.children as ReactNode) } };
}
