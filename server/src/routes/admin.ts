import { Router } from "express";

import dashboard from "./admin-sub/dashboard";
import system from "./admin-sub/system";
import users from "./admin-sub/users";
import audit from "./admin-sub/audit";
import grading from "./admin-sub/grading";
import classAssignments from "./admin-sub/classAssignments";
import subjectClassification from "./admin-sub/subjectClassification";
import gradingProfiles from "./admin-sub/gradingProfiles";
import teacherArchives from "./admin-sub/teacherArchives";
import departure from "./admin-sub/departure";
import loadHistory from "./admin-sub/loadHistory";

const router = Router();

dashboard(router);
system(router);
users(router);
audit(router);
grading(router);
classAssignments(router);
subjectClassification(router);
gradingProfiles(router);
teacherArchives(router);
departure(router);
loadHistory(router);

export default router;

