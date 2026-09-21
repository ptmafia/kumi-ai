// B8: was `export * from "@ptengine/design-components"`, unlike the other
// 17 ui/*.tsx re-export files, which all use named `export { … }`. The
// design-lint gate's LIB_COMPONENTS list (rule 4: "no appearance className
// on library components") is derived by regex-matching `export { … }` in
// this directory, so `export *` made it blind to the entire Sidebar family
// — including the App.tsx:240 `bg-background` hit this blind spot let
// through (fixed alongside this). Only the names App.tsx actually imports
// are re-exported; add more here if a future call site needs them.
export {
  Sidebar,
  SidebarProvider,
  SidebarHeader,
  SidebarContent,
  SidebarFooter,
  SidebarMenu,
  SidebarMenuItem,
  SidebarMenuButton,
  SidebarInset,
  SidebarTrigger,
  useSidebar,
} from "@ptengine/design-components";
