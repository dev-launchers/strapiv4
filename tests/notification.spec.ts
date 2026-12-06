import { test, expect, APIRequestContext } from '@playwright/test';
import { api, strapiConnect } from './utils';
import config from '../init/config';


let notificationIdeaId = 0;

test.describe('/api/notification', () => {

    test("Create new notification on idea create", async ({ request }) => {
        // Create a new IdeaCard
        const newIdea = await api(request).post("/api/idea-cards", {
            ideaName: "TestNotificationIdea",
            tagline: "Yay!",
            description: "I am testing",
            targetAudience: "Yes",
            features: "Yes",
            experience: "Yes",
            extraInfo: "Yes",
            involveLevel: "minimum",
            status: "workshopping",
        });

        // Capture the idea ID for this notification test 
        notificationIdeaId = newIdea.id;

        // Fetch all the noticationsa after the new Idea is created
        const notifications = await api(request).get("/api/notifications?populate=*");

        // Filter the notification related to the new idea
        const notification = notifications.data.find(
            (item) =>
                item.attributes.event.data.attributes.entityId === newIdea.id &&
                item.attributes.event.data.attributes.entityType === "IdeaCard"
        );

        // Ensure the notification exists and has correct attributes
        expect(notification).toBeDefined();
        expect(notification.attributes.event.data.attributes.action).toBe("Idea Created");
        expect(notification.attributes.event.data.attributes.content).toBe("I am testing");
        expect(notification.attributes.user.data.attributes.username).toBe(config.user.username);
        expect(notification.attributes.readDateTime).toBeNull();

        // Update read time of the notification
        const notificationID = notification.id;
        const readDateTime = new Date().toISOString();
        await api(request).put(`/api/notifications/${notificationID}`, {
            readDateTime
        });

        const notificationRead = await api(request).get(`/api/notifications/${notificationID}?populate=*`);
        expect(notificationRead).toBeDefined();
        expect(notificationRead.data.attributes.event.data.attributes.action).toBe("Idea Created");
        expect(notificationRead.data.attributes.event.data.attributes.content).toBe("I am testing");
        expect(notificationRead.data.attributes.user.data.attributes.username).toBe(config.user.username);
        expect(notificationRead.data.attributes.readDateTime).toBe(readDateTime);
    });

    test.describe("comment notifications", () => {
        let user2Request: APIRequestContext;

        // Notifications in the current user's feed caused by a given comment
        const commentNotifications = async (req, commentId) => {
            const notifications = await api(req).get("/api/notifications?populate=event,user&pagination[pageSize]=100");
            return notifications.data.filter(
                (item) =>
                    item.attributes.event?.data?.attributes?.entityType === "Comment" &&
                    item.attributes.event?.data?.attributes?.originatedEntityId === commentId
            );
        };

        test.beforeAll(async ({ playwright }) => {
            const anon = await playwright.request.newContext({ baseURL: process.env.URL });
            const login = await anon.post("/api/auth/local", {
                data: { identifier: config.user2.username, password: config.user2.password },
            });
            expect(login.status()).toBe(200);
            const { jwt } = await login.json();
            await anon.dispose();
            user2Request = await playwright.request.newContext({
                baseURL: process.env.URL,
                extraHTTPHeaders: { Authorization: `Bearer ${jwt}` },
            });
        });

        test.afterAll(async () => {
            await user2Request?.dispose();
        });

        test("Idea owner is notified when another user comments, commenter is not", async ({ request }) => {
            // tester2 comments on tester's idea (tester is the idea owner)
            const newComment = await api(user2Request).post("/api/comments", {
                idea_card: { id: notificationIdeaId },
                text: "Comment from tester2",
            });

            const ownerNotifications = await commentNotifications(request, newComment.id);
            expect(ownerNotifications).toHaveLength(1);
            expect(ownerNotifications[0].attributes.event.data.attributes.action).toBe("Commented");
            expect(ownerNotifications[0].attributes.event.data.attributes.entityId).toBe(notificationIdeaId);
            expect(ownerNotifications[0].attributes.readDateTime).toBeNull();

            expect(await commentNotifications(user2Request, newComment.id)).toHaveLength(0);
        });

        test("Previous participant is notified, comment author is not", async ({ request }) => {
            // tester (owner) comments; tester2 participated in the previous test
            const newComment = await api(request).post("/api/comments", {
                idea_card: { id: notificationIdeaId },
                text: "Reply from the owner",
            });

            expect(await commentNotifications(request, newComment.id)).toHaveLength(0);

            const participantNotifications = await commentNotifications(user2Request, newComment.id);
            expect(participantNotifications).toHaveLength(1);
            expect(participantNotifications[0].attributes.event.data.attributes.content).toBe("Reply from the owner");
        });

        test("Editing a comment does not create notifications", async ({ request }) => {
            const newComment = await api(user2Request).post("/api/comments", {
                idea_card: { id: notificationIdeaId },
                text: "Original text",
            });
            const before = await commentNotifications(request, newComment.id);
            expect(before).toHaveLength(1);

            await api(user2Request).put(`/api/comments/${newComment.id}`, { text: "Edited text" });

            expect(await commentNotifications(request, newComment.id)).toHaveLength(1);
            expect(await commentNotifications(user2Request, newComment.id)).toHaveLength(0);
        });
    });

    test("Comment notification can be marked as read", async ({ request }) => {
        // Notification for the idea owner (tester), created by tester2's comment above
        const notifications = await api(request).get("/api/notifications?populate=event,user&pagination[pageSize]=100");

        const notification = notifications.data.reverse().find(
            (item) =>
                item.attributes.event?.data?.attributes?.entityId == notificationIdeaId &&
                item.attributes.event?.data?.attributes?.entityType === "Comment" &&
                item.attributes.readDateTime === null
        );

        // Schema Checks
        expect(notification).toBeDefined();
        expect(notification.attributes.event.data.attributes.action).toBe("Commented");
        expect(notification.attributes.user.data.attributes.username).toBe(config.user.username);
        expect(notification.attributes.readDateTime).toBeNull();

        // Update the notification as read and check the readDateTime
        const readDateTime = new Date().toISOString();
        const updatedNotification = await api(request).put(`/api/notifications/${notification.id}`, {
            readDateTime: readDateTime,
        });
        expect(updatedNotification.attributes.readDateTime).toBe(readDateTime);

    });

    test("Ensure notifications are allowed by policy", async ({ request }) => {
        const strapiInstance = await strapiConnect();
        const testId = 8888;

        const myUser = await strapi.db.query('plugin::users-permissions.user').findOne({
            where: { username: config.user.username }
        });

        const newEvent = await strapiInstance.entityService.create('api::event.event', {
            data: {
                content: 'Testing User Access to Notifications',
                entityType: "IdeaCard",
                entityId: testId,
                action: "Test",
                createdDateTime: new Date(),
            },
        });
        const newNotification = await strapiInstance.entityService.create("api::notification.notification", {
            data: {
                event: newEvent.id,
                createdDateTime: new Date(),
                user: myUser,
            },
        });

        const notifications = await api(request).get("/api/notifications?populate=event,user");
        const notification = notifications.data.find(
            item => item.attributes.event.data.attributes.entityId === testId &&
                item.attributes.event.data.attributes.entityType === "IdeaCard"
        );

        // Check that the notification exists and has correct attributes
        expect(notification).toBeDefined();
        expect(notification.attributes.event.data.attributes.action).toBe('Test');
        expect(notification.attributes.event.data.attributes.content).toBe('Testing User Access to Notifications');
        expect(notification.attributes.user.data.attributes.username).toBe(config.user.username);

        // Fetch the notification by its ID and check the event and user data
        const notificationById = await api(request).get(`/api/notifications/${newNotification.id}?populate=*`);
        expect(notificationById.data.attributes.event.data.attributes.action).toBe('Test');
        expect(notificationById.data.attributes.event.data.attributes.content).toBe('Testing User Access to Notifications');
        expect(notificationById.data.attributes.user.data.attributes.username).toBe(config.user.username);

    });

    test("Ensure notifications are filtered by policy", async ({ request }) => {
        const strapiInstance = await strapiConnect();
        const testId = 9999;

        const otherUser = await strapi.db.query('plugin::users-permissions.user').findOne({
            where: { username: config.user2.username }
        });

        // Create a new event with a valid action, for the other user
        const newEvent = await strapiInstance.entityService.create('api::event.event', {
            data: {
                content: 'Testing User Access to Notifications',
                entityType: "IdeaCard",
                entityId: testId,
                action: "Idea Created",  // Ensure the action is valid
                createdDateTime: new Date(),
            },
        });

        const newNotification = await strapiInstance.entityService.create("api::notification.notification", {
            data: {
                event: newEvent.id,
                createdDateTime: new Date(),
                user: otherUser,
            },
        });

        const notifications = await api(request).get("/api/notifications?populate=*");
        const notification = notifications.data.find(
            item => (item.attributes.event.data.attributes.entityId === testId && item.attributes.event.data.attributes.entityType === "IdeaCard"
            ));

        expect(notification).toBeUndefined();

        const error = await api(request).get(`/api/notifications/${newNotification.id}?populate=*`, 403);
        expect(error.error.name).toBe('ForbiddenError');

        const error2 = await api(request).get(`/api/notifications/9999?populate=*`, 404);
        expect(error2.error.name).toBe('NotFoundError');

    });
})
