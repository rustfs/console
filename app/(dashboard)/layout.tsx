import { SidebarProvider, SidebarInset } from "@/components/ui/sidebar"
import { StorageUnitProvider } from "@/contexts/storage-unit-context"
import { AppSidebar } from "@/components/app-sidebar"
import { AppTopNav } from "@/components/app-top-nav"
import { DashboardAuthGuard } from "@/components/dashboard-auth-guard"
import { ApiProvider } from "@/contexts/api-context"
import { S3Provider } from "@/contexts/s3-context"
import { TaskProvider } from "@/contexts/task-context"
import { BucketWorkspace, KvDirectoryProvider } from "@/components/kv-cache/directory"
import { PermissionsProvider } from "@/hooks/use-permissions"

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return (
    <ApiProvider>
      <StorageUnitProvider>
        <S3Provider>
          <PermissionsProvider>
            <TaskProvider>
              <DashboardAuthGuard>
                <KvDirectoryProvider>
                  <SidebarProvider defaultOpen style={{ "--sidebar-width": "14rem" } as React.CSSProperties}>
                    <AppSidebar />
                    <SidebarInset className="min-w-0 bg-background">
                      <div className="flex min-w-0 flex-1 flex-col">
                        <AppTopNav />
                        <main
                          id="main-content"
                          tabIndex={-1}
                          className="mx-auto w-full min-w-0 max-w-[1600px] flex-1 scroll-mt-24 px-4 py-5 sm:px-6 sm:py-6 xl:px-9"
                        >
                          <BucketWorkspace>{children}</BucketWorkspace>
                        </main>
                      </div>
                    </SidebarInset>
                  </SidebarProvider>
                </KvDirectoryProvider>
              </DashboardAuthGuard>
            </TaskProvider>
          </PermissionsProvider>
        </S3Provider>
      </StorageUnitProvider>
    </ApiProvider>
  )
}
