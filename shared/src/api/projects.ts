import { z } from "zod";

/** The declared project of a model request (section 11.4): a project id in decimal. */
export const PROJECT_HEADER = "X-IRL-Project";

const ProjectName = z.string().trim().min(1).max(60);

/** PA-83: projects are archived (`active` false), never deleted, so records keep their names. */
export const ProjectInfo = z.object({ id: z.number().int(), name: z.string(), active: z.boolean() });
export type ProjectInfo = z.infer<typeof ProjectInfo>;

/** GET /api/client/projects (active only, by name) and GET /api/admin/projects (all). */
export const ProjectListResponse = z.object({ projects: z.array(ProjectInfo) });
export type ProjectListResponse = z.infer<typeof ProjectListResponse>;

export const ProjectResponse = z.object({ project: ProjectInfo });
export type ProjectResponse = z.infer<typeof ProjectResponse>;

/** Names are unique ignoring case (PA-83). */
export const CreateProjectRequest = z.object({ name: ProjectName });
export type CreateProjectRequest = z.infer<typeof CreateProjectRequest>;

export const UpdateProjectRequest = z
  .object({ name: ProjectName.optional(), active: z.boolean().optional() })
  .refine((u) => u.name !== undefined || u.active !== undefined);
export type UpdateProjectRequest = z.infer<typeof UpdateProjectRequest>;
