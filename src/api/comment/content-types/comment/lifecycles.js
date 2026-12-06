module.exports = {
  beforeCreate(event) {
    const ctx = strapi.requestContext.get();
    event.params.data.user = ctx.state.user;
    event.params.data.author = ctx.state.user.username;
  },

  beforeUpdate(event) {
    // Only content fields (e.g. text) are editable — prevent the owner
    // from reassigning the comment via the update payload.
    delete event.params.data.user;
    delete event.params.data.author;
    delete event.params.data.authorId;
    delete event.params.data.idea_card;
  },

  async afterCreate(event) {
    const { id: commentId, text: commentText } = event.result;
    const comment = await strapi.entityService.findOne(
        "api::comment.comment",
        commentId,
        { populate: ["idea_card", "user"] }
    );

    const idea = comment?.idea_card;
    const currentUserId = comment?.user?.id;
    if (!idea || !currentUserId) return;

    // Subscriptions on an idea are keyed by the idea id. Older rows were
    // created with entityType "Comment", newer ones with "IdeaCard".
    const ideaSubscriptionTypes = ["IdeaCard", "Comment"];

    // Get idea owner
    const ideaWithOwner = await strapi.entityService.findOne(
        "api::idea-card.idea-card",
        idea.id,
        { populate: ["ideaOwner"] }
    );
    const ideaOwnerId = ideaWithOwner?.ideaOwner?.id;

    // Get all active subscribers (previous participants) for this idea
    const existingSubscriptions = await strapi.entityService.findMany(
        "api::subscription.subscription",
        {
          filters: {
            entityId: idea.id,
            entityType: { $in: ideaSubscriptionTypes },
            active: true,
          },
          populate: ["user"],
        }
    );

    // Build unique set of user IDs to notify: idea owner + participants,
    // never the commenter themselves
    const usersToNotify = new Set();
    if (ideaOwnerId) usersToNotify.add(ideaOwnerId);
    for (const sub of existingSubscriptions) {
      if (sub.user?.id) usersToNotify.add(sub.user.id);
    }
    usersToNotify.delete(currentUserId);

    // Subscribe the commenter if not already subscribed (an inactive
    // subscription means they unsubscribed, so leave it alone)
    const commenterSubscription = await strapi.entityService.findMany(
        "api::subscription.subscription",
        {
          filters: {
            user: { id: currentUserId },
            entityId: idea.id,
            entityType: { $in: ideaSubscriptionTypes },
          },
          limit: 1,
        }
    );

    if (!commenterSubscription.length) {
      await strapi.entityService.create("api::subscription.subscription", {
        data: {
          entityType: "IdeaCard",  // Fixed: subscription is on the idea, not a comment
          entityId: idea.id,
          createdDateTime: new Date(),
          active: true,
          user: currentUserId,
        },
      });
    }

    // Create the event record
    const newEvent = await strapi.entityService.create("api::event.event", {
      data: {
        action: "Commented",
        entityName: ideaWithOwner?.ideaName ?? idea.ideaName,
        content: commentText,
        entityType: "Comment",
        entityId: idea.id,
        originatedEntityId: commentId,
        eventUser: currentUserId,
        createdDateTime: new Date(),
      },
    });

    // Create one notification per user to notify
    for (const userId of usersToNotify) {
      await strapi.entityService.create("api::notification.notification", {
        data: {
          user: userId,
          event: newEvent.id,
          createdDateTime: new Date(),
          readDateTime: null,
        },
      });
    }

  },
};